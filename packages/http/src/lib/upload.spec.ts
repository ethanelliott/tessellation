import { createHash } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  LOG_SINK,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  authenticated,
  HttpServer,
  provideAuth,
  provideHttp,
  routes,
  type RouteTree,
  upload,
  type Upload,
} from '../index.js';
import { compileRoutes } from './compile.js';
import { buildOpenApi } from './openapi.js';
import { BodyQueue } from './transports/transport.js';

// uWebSockets.js is an optional dependency: where it is missing, run the
// node:http variants only.
const UWS_MODULE = 'uWebSockets.js';
const TRANSPORTS = (await import(UWS_MODULE).then(
  () => true,
  () => false,
))
  ? ['node', 'uws']
  : ['node'];

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const KEY = 'upload-test-key';

async function start(
  tree: RouteTree,
  http: Record<string, unknown>,
): Promise<{ server: HttpServer; url: string; port: number }> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', bodyLimit: '1kb', ...http },
      }),
      provide(LOG_SINK, { useValue: { write: () => undefined } }),
      provideAuth(apiKeyAuth({ keys: { ada: KEY } })),
      provideHttp({ routes: [tree] }),
    ],
  });
  apps.push(app);
  await app.start();
  const server = app.injector.get(HttpServer);
  return {
    server,
    url: `http://127.0.0.1:${server.port}`,
    port: server.port ?? 0,
  };
}

/** Bytes of a repeating pattern, so corruption or reordering shows. */
function pattern(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = (index * 31 + (index >> 10)) & 0xff;
  }
  return bytes;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Reads an upload, hashing it and counting its chunks. */
async function digest(
  body: Upload,
): Promise<{ bytes: number; sha256: string; chunks: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  let chunks = 0;
  for await (const chunk of body) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    chunks += 1;
  }
  return { bytes, sha256: hash.digest('hex'), chunks };
}

/** A request body sent in pieces, with chunked transfer encoding. */
function chunked(
  pieces: number,
  size: number,
  produced?: { bytes: number },
): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent === pieces) {
        controller.close();
        return;
      }
      sent += 1;
      if (produced !== undefined) produced.bytes += size;
      controller.enqueue(pattern(size));
    },
  });
}

/** A raw request with node:http, to control exactly what is sent. */
function rawRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    chunks?: readonly Uint8Array[];
    agent?: Agent;
  },
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const client = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'POST',
        path: options.path,
        headers: options.headers,
        agent: options.agent ?? false,
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (text: string) => (body += text));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    // The server may answer and close before the whole body is sent.
    client.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') {
        reject(error);
      }
    });
    for (const chunk of options.chunks ?? []) {
      client.write(chunk);
    }
    client.end();
  });
}

describe.each(TRANSPORTS)('Uploads over %s', (transport) => {
  const config = { transport };

  it('streams bodies far larger than http.bodyLimit to the handler', async () => {
    const calls: string[] = [];
    const tree = routes('/files', (r) => [
      r.put('/:name', {
        params: z.object({ name: z.string() }),
        body: upload({ limit: '64mb' }),
        handler: async ({ params, body }) => {
          calls.push(params.name);
          return {
            name: params.name,
            contentType: body.contentType,
            length: body.length,
            ...(await digest(body)),
          };
        },
      }),
    ]);
    const { url } = await start(tree, config);
    const data = pattern(3 * 1024 * 1024 + 17);

    const fixed = await fetch(`${url}/files/one.bin`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: data,
    });
    expect(fixed.status).toBe(200);
    const result = (await fixed.json()) as Record<string, unknown>;
    expect(result).toMatchObject({
      name: 'one.bin',
      contentType: 'application/octet-stream',
      length: data.byteLength,
      bytes: data.byteLength,
      sha256: sha256(data),
    });
    // It arrived in pieces, not as one buffer.
    expect(result['chunks']).toBeGreaterThan(1);

    // Chunked transfer encoding, with no length declared.
    const streamed = await fetch(`${url}/files/two.bin`, {
      method: 'PUT',
      body: chunked(40, 64 * 1024),
      duplex: 'half',
    } as RequestInit);
    expect(streamed.status).toBe(200);
    const result2 = (await streamed.json()) as Record<string, unknown>;
    expect(result2['bytes']).toBe(40 * 64 * 1024);
    expect(result2['length']).toBeUndefined();
    expect(calls).toEqual(['one.bin', 'two.bin']);
  });

  it('slows the client down while the handler falls behind', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const tree = routes('/slow', (r) => [
      r.post('/', {
        body: upload({ limit: '1gb' }),
        handler: async ({ body }) => {
          started.resolve();
          await release.promise;
          return digest(body);
        },
      }),
    ]);
    const { url } = await start(tree, config);
    const produced = { bytes: 0 };
    const total = 256 * 1024 * 1024;

    const response = fetch(`${url}/slow`, {
      method: 'POST',
      body: chunked(total / (64 * 1024), 64 * 1024, produced),
      duplex: 'half',
    } as RequestInit);
    await started.promise;
    await sleep(500);

    // Socket buffers hold some, but the client is held back long before
    // the whole body is sent.
    expect(produced.bytes).toBeLessThan(64 * 1024 * 1024);
    release.resolve();
    const result = await response;
    expect(result.status).toBe(200);
    expect(((await result.json()) as { bytes: number }).bytes).toBe(total);
  });

  it('refuses a declared length over the limit before calling the handler', async () => {
    let called = false;
    const tree = routes('/small', (r) => [
      r.post('/', {
        body: upload({ limit: 1000 }),
        handler: async ({ body }) => {
          called = true;
          return digest(body);
        },
      }),
    ]);
    const { port } = await start(tree, config);

    const response = await rawRequest(port, {
      path: '/small',
      headers: { 'content-length': '5000' },
      chunks: [pattern(5000)],
    });

    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toMatchObject({
      code: 'body_too_large',
    });
    expect(called).toBe(false);
  });

  it('fails with 413 once a chunked body passes the limit', async () => {
    let failure: unknown;
    const tree = routes('/small', (r) => [
      r.post('/', {
        body: upload({ limit: 1000 }),
        handler: async ({ body }) => {
          try {
            return await digest(body);
          } catch (error) {
            failure = error;
            throw error;
          }
        },
      }),
    ]);
    const { port } = await start(tree, config);

    const response = await rawRequest(port, {
      path: '/small',
      headers: { 'transfer-encoding': 'chunked' },
      chunks: [pattern(600), pattern(600)],
    });

    expect(response.status).toBe(413);
    expect(failure).toMatchObject({ status: 413 });
  });

  it('refuses content types the route does not take with 415', async () => {
    const tree = routes('/images', (r) => [
      r.post('/', {
        body: upload({ types: ['image/*', 'application/pdf'] }),
        handler: async ({ body }) => ({
          type: body.contentType,
          ...(await digest(body)),
        }),
      }),
    ]);
    const { url } = await start(tree, config);

    const refused = await fetch(`${url}/images`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'not an image',
    });
    expect(refused.status).toBe(415);
    expect(await refused.json()).toMatchObject({
      code: 'unsupported_media_type',
      detail:
        'The request body must be image/* or application/pdf, not text/plain.',
    });

    for (const type of ['image/png', 'IMAGE/JPEG', 'application/pdf; x=1']) {
      const accepted = await fetch(`${url}/images`, {
        method: 'POST',
        headers: { 'content-type': type },
        body: pattern(100),
      });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ type, bytes: 100 });
    }
  });

  it('runs middleware before reading anything', async () => {
    let called = false;
    const tree = routes('/private', (r) => [
      r.post('/', {
        middleware: [authenticated()],
        body: upload({ limit: '1gb' }),
        handler: async ({ body }) => {
          called = true;
          return digest(body);
        },
      }),
    ]);
    const { url, port } = await start(tree, config);

    const refused = await rawRequest(port, {
      path: '/private',
      headers: { 'content-length': String(64 * 1024) },
      chunks: [pattern(64 * 1024)],
    });
    expect(refused.status).toBe(401);
    expect(called).toBe(false);

    const accepted = await fetch(`${url}/private`, {
      method: 'POST',
      headers: { 'x-api-key': KEY },
      body: pattern(64 * 1024),
    });
    expect(accepted.status).toBe(200);
  });

  it('can read the body only once', async () => {
    const tree = routes('/twice', (r) => [
      r.post('/', {
        body: upload(),
        handler: async ({ body }) => {
          await body.bytes();
          return body.text();
        },
      }),
    ]);
    const { url } = await start(tree, config);

    const response = await fetch(`${url}/twice`, {
      method: 'POST',
      body: 'hello',
    });

    expect(response.status).toBe(500);
  });

  it('offers the body as a web stream and as text', async () => {
    const tree = routes('/forms', (r) => [
      r.post('/stream', {
        body: upload(),
        handler: async ({ body }) => {
          const text = await new Response(body.stream()).text();
          return { text };
        },
      }),
      r.post('/text', {
        body: upload(),
        handler: async ({ body }) => ({ text: await body.text() }),
      }),
    ]);
    const { url } = await start(tree, config);

    for (const path of ['stream', 'text']) {
      const response = await fetch(`${url}/forms/${path}`, {
        method: 'POST',
        body: 'héllo wörld',
      });
      expect(await response.json()).toEqual({ text: 'héllo wörld' });
    }
  });

  it.runIf(transport === 'node')(
    'keeps the connection when the body was read to the end',
    async () => {
      const tree = routes('/keep', (r) => [
        r.post('/read', {
          body: upload(),
          handler: async ({ body }) => digest(body),
        }),
        r.post('/unread', {
          body: upload({ limit: '1gb' }),
          handler: () => ({ ignored: true }),
        }),
      ]);
      const { port } = await start(tree, config);
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });

      const read = await rawRequest(port, {
        agent,
        path: '/keep/read',
        headers: { 'content-length': '100' },
        chunks: [pattern(100)],
      });
      expect(read.headers['connection']).not.toBe('close');

      const unread = await rawRequest(port, {
        agent,
        path: '/keep/unread',
        headers: { 'content-length': String(4 * 1024 * 1024) },
        chunks: [pattern(4 * 1024 * 1024)],
      });
      expect(unread.status).toBe(200);
      expect(unread.headers['connection']).toBe('close');
      agent.destroy();
    },
  );
});

describe('Uploads in memory', () => {
  it('stream the body through the testing transport too', async () => {
    const tree = routes('/files', (r) => [
      r.post('/', {
        body: upload({ limit: 10 }),
        handler: async ({ body }) => ({ text: await body.text() }),
      }),
    ]);
    const { server } = await start(tree, { transport: 'none' });

    const ok = await server.request({
      method: 'POST',
      path: '/files',
      body: 'small',
    });
    expect(ok.json()).toEqual({ text: 'small' });

    const tooLarge = await server.request({
      method: 'POST',
      path: '/files',
      body: 'more than ten bytes',
    });
    expect(tooLarge.status).toBe(413);
  });
});

describe('upload()', () => {
  it('checks its options', () => {
    expect(() => upload({ limit: 'lots' })).toThrow(/size such as "5gb"/);
    expect(() => upload({ types: [] })).toThrow(/at least one content type/);
    expect(() => upload({ types: ['png'] })).toThrow(/"png"/);
    expect(upload({ limit: '2kb' }).limit).toBe(2048);
  });

  it('cannot be combined with accepts', () => {
    const tree = routes('/files', (r) => [
      r.post('/', {
        body: upload(),
        accepts: ['multipart'],
        handler: () => undefined,
      }),
    ]);
    expect(() => compileRoutes([tree])).toThrow(/upload\(\{ types \}\)/);
  });

  it('is documented as a binary request body', () => {
    const tree = routes('/files', (r) => [
      r.put('/any', { body: upload(), handler: () => undefined }),
      r.put('/images', {
        body: upload({ types: ['image/png', 'image/webp'] }),
        handler: () => undefined,
      }),
    ]);
    const doc = buildOpenApi(compileRoutes([tree]), {
      title: 'Uploads',
      version: '1',
    }) as unknown as {
      paths: Record<string, { put: Record<string, unknown> }>;
    };
    const binary = { schema: { type: 'string', format: 'binary' } };

    const any = doc.paths['/files/any']?.put as Record<string, unknown>;
    expect(any['requestBody']).toEqual({
      required: true,
      content: { 'application/octet-stream': binary },
    });
    expect(Object.keys(any['responses'] as object)).toEqual(
      expect.arrayContaining(['413']),
    );
    expect(Object.keys(any['responses'] as object)).not.toContain('415');

    const images = doc.paths['/files/images']?.put as Record<string, unknown>;
    expect(images['requestBody']).toEqual({
      required: true,
      content: { 'image/png': binary, 'image/webp': binary },
    });
    expect(Object.keys(images['responses'] as object)).toEqual(
      expect.arrayContaining(['413', '415']),
    );
  });
});

async function drain(source: AsyncIterable<Uint8Array>): Promise<number> {
  let bytes = 0;
  for await (const chunk of source) {
    bytes += chunk.byteLength;
  }
  return bytes;
}

describe('BodyQueue', () => {
  it('pauses reading past the high-water mark and resumes once drained', async () => {
    const events: string[] = [];
    const queue = new BodyQueue(
      1_000_000,
      {
        pause: () => events.push('pause'),
        resume: () => events.push('resume'),
      },
      100,
    );

    queue.push(pattern(60));
    expect(events).toEqual([]);
    queue.push(pattern(60));
    expect(events).toEqual(['pause']);
    queue.push(pattern(60));
    queue.end();

    const sizes: number[] = [];
    for await (const chunk of queue) {
      sizes.push(chunk.byteLength);
    }
    expect(sizes).toEqual([60, 60, 60]);
    expect(events).toEqual(['pause', 'resume']);
  });

  it('fails past its limit and when told to', async () => {
    const flow = { pause: () => undefined, resume: () => undefined };
    const large = new BodyQueue(100, flow);
    expect(large.push(pattern(60))).toBe(true);
    expect(large.push(pattern(60))).toBe(false);
    await expect(drain(large)).rejects.toMatchObject({
      status: 413,
    });

    const gone = new BodyQueue(100, flow);
    const reading = drain(gone);
    gone.fail(new Error('gone'));
    await expect(reading).rejects.toThrow('gone');
  });
});
