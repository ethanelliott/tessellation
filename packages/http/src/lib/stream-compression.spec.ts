import { get } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  brotliDecompressSync,
  createGunzip,
  gunzipSync,
  zstdDecompressSync,
} from 'node:zlib';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
  sse,
  stream,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();
const DECOMPRESS = {
  zstd: zstdDecompressSync,
  br: brotliDecompressSync,
  gzip: gunzipSync,
};
const ROWS = Array.from(
  { length: 20_000 },
  (_, index) => `${index},name ${index}\n`,
);

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function* rows(): AsyncGenerator<string> {
  for (const [index, row] of ROWS.entries()) {
    if (index % 1000 === 0) {
      await sleep(1);
    }
    yield row;
  }
}

async function* forever(): AsyncGenerator<string> {
  for (let tick = 0; ; tick += 1) {
    yield `tick ${tick}\n`;
    await sleep(60_000);
  }
}

const tree = routes('/', (r) => [
  r.get('/rows', {
    handler: () => stream(rows(), { contentType: 'text/csv' }),
  }),
  r.get('/tagged', {
    handler: () =>
      stream(rows(), { contentType: 'text/csv', headers: { etag: '"v1"' } }),
  }),
  r.get('/forever', {
    handler: () => stream(forever(), { contentType: 'text/plain' }),
  }),
  r.get('/image', {
    handler: () => stream(rows(), { contentType: 'image/png' }),
  }),
  r.get('/encoded', {
    handler: () =>
      stream(rows(), {
        contentType: 'text/csv',
        headers: { 'content-encoding': 'custom' },
      }),
  }),
  r.get('/part', {
    handler: () =>
      stream(rows(), {
        status: 206,
        contentType: 'text/csv',
        headers: { 'content-range': 'bytes 0-9/100' },
      }),
  }),
  r.get('/broken', {
    handler: () =>
      stream(
        (async function* () {
          yield 'first\n';
          await sleep(20);
          throw new Error('source failed');
        })(),
        { contentType: 'text/plain' },
      ),
  }),
  r.get('/events', {
    handler: () => sse((events) => void events.send({ data: 'plain' })),
  }),
  r.get('/compressed-events', {
    handler: () =>
      sse((events) => void events.send({ data: 'squeezed' }), {
        compress: true,
      }),
  }),
]);

async function start(transport: string): Promise<{
  app: Application;
  url: string;
}> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: {
          port: 0,
          host: '127.0.0.1',
          transport,
          drainTimeout: '100ms',
          compression: { enabled: true },
        },
      }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return {
    app,
    url: `http://127.0.0.1:${app.injector.get(HttpServer).port}`,
  };
}

interface Raw {
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  complete: boolean;
}

function fetchRaw(
  url: string,
  encoding: string,
  onText?: (text: string) => void,
): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const request = get(url, { headers: { 'accept-encoding': encoding } });
    request.on('error', reject);
    request.on('response', (response) => {
      request.off('error', reject);
      request.on('error', () => undefined);
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', () => undefined);
      response.on('close', () =>
        resolve({
          headers: response.headers,
          body: Buffer.concat(chunks),
          complete: response.complete,
        }),
      );
      if (onText !== undefined) {
        const gunzip = createGunzip();
        gunzip.on('error', () => undefined);
        gunzip.on('data', (chunk: Buffer) => onText(chunk.toString()));
        response.pipe(gunzip);
      }
    });
  });
}

describe.each(TRANSPORTS)('Stream compression over %s', (transport) => {
  it('compresses a stream with each encoding', async () => {
    const { url } = await start(transport);
    for (const encoding of ['zstd', 'br', 'gzip'] as const) {
      const { headers, body } = await fetchRaw(`${url}/rows`, encoding);
      expect(headers['content-encoding']).toBe(encoding);
      expect(headers['vary']).toBe('Accept-Encoding');
      expect(DECOMPRESS[encoding](body).toString()).toBe(ROWS.join(''));
      expect(body.byteLength).toBeLessThan(ROWS.join('').length / 2);
    }
  });

  it('leaves alone what cannot be compressed again, or in part', async () => {
    const { url } = await start(transport);
    for (const path of ['/image', '/part', '/encoded']) {
      const { headers, body } = await fetchRaw(url + path, 'gzip');
      expect(headers['content-encoding']).toBe(
        path === '/encoded' ? 'custom' : undefined,
      );
      expect(body.toString()).toBe(ROWS.join(''));
    }
  });

  it('weakens an etag, as the bytes are no longer the ones it named', async () => {
    const { url } = await start(transport);
    const [compressed, plain] = await Promise.all(
      ['gzip', 'identity'].map((encoding) =>
        fetchRaw(`${url}/tagged`, encoding),
      ),
    );
    expect(compressed.headers['etag']).toBe('W/"v1"');
    expect(plain.headers['etag']).toBe('"v1"');
  });

  it('sends each chunk while the source waits for the next', async () => {
    const { app, url } = await start(transport);
    const seen: PromiseWithResolvers<string> = Promise.withResolvers();

    const response = fetchRaw(`${url}/forever`, 'gzip', seen.resolve);

    expect(await seen.promise).toBe('tick 0\n');
    await app.stop();
    expect((await response).complete).toBe(false);
  });

  it('closes the connection when the source fails part-way', async () => {
    const { url } = await start(transport);
    const { complete } = await fetchRaw(`${url}/broken`, 'gzip');
    expect(complete).toBe(false);
  });

  it('compresses events only when asked, and ends them whole on shutdown', async () => {
    const { app, url } = await start(transport);
    const seen: PromiseWithResolvers<undefined> = Promise.withResolvers();
    let text = '';

    const plain = fetchRaw(`${url}/events`, 'gzip');
    const squeezed = fetchRaw(`${url}/compressed-events`, 'gzip', (chunk) => {
      text += chunk;
      if (text.includes('squeezed')) {
        seen.resolve(undefined);
      }
    });
    await seen.promise;
    await app.stop();

    const [first, second] = await Promise.all([plain, squeezed]);
    expect(first.headers['content-encoding']).toBeUndefined();
    expect(first.body.toString()).toContain('data: plain');
    expect(second.headers['content-encoding']).toBe('gzip');
    expect(second.complete).toBe(true);
    expect(gunzipSync(second.body).toString()).toContain('data: squeezed');
  });
});
