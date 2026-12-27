import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { type ClientHttp2Session, connect, constants } from 'node:http2';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect as tlsConnect } from 'node:tls';

import type { LogRecord } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { WebSocket } from 'ws';

import {
  HttpServer,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  sse,
  stream,
  upload,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();

const LONG_TEXT = 'x'.repeat(9_000_000);

const directory = mkdtempSync(path.join(tmpdir(), 'tessellation-tls-'));
const file = (name: string): string => path.join(directory, name);

function createCertificate(name: string): void {
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
      ...['-keyout', file(`${name}.key`), '-out', file(`${name}.crt`)],
      ...['-subj', `/CN=${name}`, '-addext', 'subjectAltName=DNS:localhost'],
    ],
    { stdio: 'ignore' },
  );
}

beforeAll(() => {
  createCertificate('first');
  createCertificate('second');
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

const apps: TestApplication[] = [];
const sessions: ClientHttp2Session[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.destroy();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

interface Served {
  readonly app: TestApplication;
  readonly url: string;
  readonly logs: LogRecord[];
  readonly aborted: string[];
}

async function serve(
  tls: Record<string, unknown> = {},
  http: Record<string, unknown> = {},
): Promise<Served> {
  copyFileSync(file('first.crt'), file('used.crt'));
  copyFileSync(file('first.key'), file('used.key'));
  const aborted: string[] = [];
  const app = await createTestApplication({
    config: {
      http: {
        host: '127.0.0.1',
        port: 0,
        transport: 'auto',
        bodyLimit: '100kb',
        ...http,
        tls: { certFile: file('used.crt'), keyFile: file('used.key'), ...tls },
      },
    },
    providers: [
      provideRoutes(
        routes('/', (r) => [
          r.get('/', {
            handler: ({ request, query }) =>
              reply(
                200,
                { headers: request.headers, query, ip: request.clientIp },
                { connection: 'keep-alive', 'x-reply': 'yes' },
              )
                .cookie('a', '1')
                .cookie('b', '2'),
          }),
          r.get('/empty', { handler: () => undefined }),
          r.post('/echo', {
            handler: async ({ request }) => ({
              text: Buffer.from(await request.body()).toString(),
            }),
          }),
          r.post('/upload', {
            body: upload(),
            handler: async ({ body }) => {
              let size = 0;
              for await (const chunk of body) {
                size += chunk.byteLength;
              }
              return { size };
            },
          }),
          r.get('/big', {
            handler: () =>
              stream(
                (async function* () {
                  for (let index = 0; index < 200; index += 1) {
                    yield new Uint8Array(10_000).fill(97);
                  }
                })(),
              ),
          }),
          r.get('/text', { handler: () => LONG_TEXT }),
          r.get('/events', {
            handler: () =>
              sse((events) => {
                events.send({ data: 'hello' });
                return () => aborted.push('events');
              }),
          }),
          r.get('/slow', {
            handler: async ({ signal }) => {
              await new Promise((resolve) => {
                setTimeout(resolve, 100);
                signal.addEventListener('abort', () => aborted.push('slow'));
              });
              return 'slow';
            },
          }),
          r.get('/until-cancelled', {
            handler: ({ signal }) =>
              new Promise<string>((resolve) => {
                signal.addEventListener('abort', () => {
                  aborted.push('until-cancelled');
                  resolve('cancelled');
                });
              }),
          }),
          r.websocket('/ws', {
            message: (socket, message) =>
              void socket.send(`echo ${String(message)}`),
          }),
        ]),
      ),
      provideHttp(),
    ],
  });
  apps.push(app);
  return {
    app,
    logs: app.logs,
    aborted,
    url: `https://localhost:${app.get(HttpServer).port}`,
  };
}

const ca = (): string[] =>
  ['first.crt', 'second.crt'].map((name) => readFileSync(file(name), 'utf8'));

interface Answer {
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
}

function session(url: string): ClientHttp2Session {
  const opened = connect(url, { ca: ca() });
  opened.on('error', () => undefined);
  sessions.push(opened);
  return opened;
}

interface Sent {
  readonly body?: string;
  readonly headers?: Record<string, string>;
}

function ask(
  opened: ClientHttp2Session,
  target: string,
  { body, headers }: Sent = {},
): Promise<Answer> {
  const [method = '', path = ''] = target.split(' ');
  return new Promise((resolve, reject) => {
    const request = opened.request({
      ':method': method,
      ':path': path,
      ...headers,
    });
    let answered = {};
    let text = '';
    request.setEncoding('utf8');
    request.on('response', (found) => (answered = found));
    request.on('data', (chunk: string) => (text += chunk));
    request.on('close', () => resolve({ headers: answered, body: text }));
    request.on('error', reject);
    request.end(body);
  });
}

function overHttp1(url: string): Promise<{ version: string; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      url,
      { ca: ca(), agent: false },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () =>
          resolve({ version: response.httpVersion, body }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

function certificateName(url: string): Promise<unknown> {
  const { port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = tlsConnect(
      {
        port: Number(port),
        host: '127.0.0.1',
        servername: 'localhost',
        ca: ca(),
      },
      () => {
        resolve(socket.getPeerCertificate().subject.CN);
        socket.destroy();
      },
    );
    socket.on('error', reject);
  });
}

function echoed(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url.replace('https', 'wss')}/ws`, {
      ca: ca(),
    });
    socket.on('open', () => socket.send('hi'));
    socket.on('message', (data: Buffer) => {
      resolve(data.toString());
      socket.close();
    });
    socket.on('error', reject);
  });
}

describe('HTTPS', () => {
  it.each([
    ...TRANSPORTS.map((transport) => [transport, true] as const),
    ['node', false] as const,
  ])(
    'answers HTTP/1.1 and WebSockets over %s, http2 %s',
    async (transport, http2) => {
      const { app, url } = await serve({ http2 }, { transport });
      expect(app.get(HttpServer).transport).toBe(transport);
      const { version, body } = await overHttp1(`${url}/?a=1`);
      expect(version).toBe('1.1');
      expect(JSON.parse(body)).toMatchObject({
        query: { a: '1' },
        headers: { host: new URL(url).host },
        ip: '127.0.0.1',
      });
      expect(await echoed(url)).toBe('echo hi');
    },
  );

  it('chooses the node transport, for HTTP/2 and renewed certificates', async () => {
    const { app, logs } = await serve();
    expect(app.get(HttpServer).transport).toBe('node');
    expect(
      logs.find((log) => log.message === 'HTTP security settings')?.fields,
    ).toMatchObject({ tls: true });
  });

  it('refuses to start without a certificate that works', async () => {
    await expect(serve({ certFile: file('none.crt') })).rejects.toThrow(
      'Could not load the certificate in',
    );
    await expect(serve({ keyFile: file('second.key') })).rejects.toThrow(
      'Could not load the certificate in',
    );
    writeFileSync(file('empty.pem'), '');
    await expect(serve({ certFile: file('empty.pem') })).rejects.toThrow(
      'Could not load the certificate in',
    );
    await expect(serve({ keyFile: file('empty.pem') })).rejects.toThrow(
      'Could not load the certificate in',
    );
    await expect(serve({ keyFile: undefined })).rejects.toThrow(
      'http.tls needs both certFile and keyFile.',
    );
  });

  it.each([true, false])(
    'takes a renewed certificate, http2 %s',
    async (http2) => {
      const { url, logs } = await serve({ http2, reloadInterval: 20 });
      const messages = (): string[] => logs.map((log) => log.message);
      expect(await certificateName(url)).toBe('first');
      writeFileSync(file('used.crt'), 'half written');
      await vi.waitFor(() =>
        expect(messages()).toContain(
          'Could not reload the TLS certificate; keeping the last one',
        ),
      );
      expect(await certificateName(url)).toBe('first');
      copyFileSync(file('second.crt'), file('used.crt'));
      copyFileSync(file('second.key'), file('used.key'));
      await vi.waitFor(() =>
        expect(messages()).toContain('TLS certificate replaced'),
      );
      expect(await certificateName(url)).toBe('second');
    },
  );
});

describe('reloading a certificate', () => {
  it.each(['used.crt', 'used.key'])(
    'keeps the last one while %s is empty',
    async (emptied) => {
      const { url, logs } = await serve({ reloadInterval: 20 });
      const messages = (): string[] => logs.map((log) => log.message);

      writeFileSync(file(emptied), '');
      await vi.waitFor(() =>
        expect(messages()).toContain(
          'Could not reload the TLS certificate; keeping the last one',
        ),
      );

      expect(messages()).not.toContain('TLS certificate replaced');
      expect(await certificateName(url)).toBe('first');
    },
  );
});

describe('HTTP/2', () => {
  it('answers requests like any other', async () => {
    const { url } = await serve();
    const client = session(url);
    const { headers, body } = await ask(client, 'GET /?a=1', {
      headers: { cookie: 'c=3' },
    });
    expect(headers).toMatchObject({
      ':status': 200,
      'x-reply': 'yes',
      'content-length': String(body.length),
    });
    expect(headers['connection']).toBeUndefined();
    expect(headers['set-cookie']).toHaveLength(2);
    expect(JSON.parse(body)).toEqual({
      headers: { host: new URL(url).host, cookie: 'c=3' },
      query: { a: '1' },
      ip: '127.0.0.1',
    });
    const head = await ask(client, 'HEAD /');
    expect(head.headers[':status']).toBe(200);
    expect(head.body).toBe('');
    expect((await ask(client, 'GET /empty')).headers[':status']).toBe(204);
    expect((await ask(client, 'GET /none')).headers[':status']).toBe(404);
    expect((await ask(client, 'GET /ws')).headers[':status']).toBe(426);
  });

  it('reads bodies with and without a declared length', async () => {
    const { url } = await serve();
    const client = session(url);
    const declared: Record<string, string>[] = [{}, { 'content-length': '5' }];
    for (const headers of declared) {
      const sent = { body: 'hello', headers };
      expect((await ask(client, 'POST /echo', sent)).body).toBe(
        '{"text":"hello"}',
      );
      expect((await ask(client, 'POST /upload', sent)).body).toBe('{"size":5}');
    }
    expect((await ask(client, 'POST /echo')).body).toBe('{"text":""}');
  });

  it('answers 413 to a body over the limit and keeps the connection', async () => {
    const { url } = await serve();
    const client = session(url);
    for (const target of ['POST /echo', 'POST /upload']) {
      const { headers } = await ask(client, target, {
        body: 'x'.repeat(5_000_000),
      });
      expect(headers[':status']).toBe(413);
    }
    expect((await ask(client, 'GET /empty')).headers[':status']).toBe(204);
  });

  it('streams with backpressure, many at once', async () => {
    const { url } = await serve();
    const client = session(url);
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => ask(client, 'GET /big')),
    );
    expect(answers.map(({ body }) => body.length)).toEqual(
      Array.from({ length: 20 }, () => 2_000_000),
    );
  });

  it('notices clients that cancel or disconnect', async () => {
    const { url, aborted } = await serve();
    const client = session(url);
    const cancelled = client.request({ ':path': '/slow' });
    setTimeout(() => cancelled.close(8), 30);
    await vi.waitFor(() => expect(aborted).toEqual(['slow']));
    const events = client.request({ ':path': '/events' });
    events.on('error', () => undefined);
    await new Promise((resolve) => events.once('data', resolve));
    client.destroy();
    await vi.waitFor(() => expect(aborted).toEqual(['slow', 'events']));
    await ask(session(url), 'GET /slow');
    expect(aborted).toHaveLength(2);
  });

  it('finishes what is running when it stops, then closes the connection', async () => {
    const { app, url } = await serve();
    const client = session(url);
    const slow = ask(client, 'GET /slow');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const started = performance.now();
    const stopped = app.stop();
    expect((await slow).body).toBe('slow');
    await stopped;
    expect(performance.now() - started).toBeLessThan(2000);
    await vi.waitFor(() => expect(client.destroyed).toBe(true));
  });

  it('closes idle connections and bodies that never arrive', async () => {
    const { url } = await serve(
      {},
      { keepAliveTimeout: 200, receiveTimeout: 50 },
    );
    const client = session(url);
    const request = client.request({ ':method': 'POST', ':path': '/echo' });
    request.on('error', () => undefined);
    await new Promise((resolve) => request.once('close', resolve));
    expect(request.rstCode).toBe(8);
    await vi.waitFor(() => expect(client.closed).toBe(true));
  });

  it('closes the connection of a client that keeps cancelling requests', async () => {
    const { url, aborted } = await serve();
    const client = session(url);
    client.on('error', () => undefined);
    const closed = new Promise((resolve) => client.once('close', resolve));
    while (!client.closed && !client.destroyed) {
      await cancel(client, 50);
    }
    await closed;
    await vi.waitFor(() => expect(aborted.length).toBeGreaterThan(256));
    expect(aborted.length).toBeLessThanOrEqual(512);
  });

  it('lets a client cancel as often as it waits for an answer', async () => {
    const { url, aborted } = await serve();
    const client = session(url);
    for (let round = 0; round < 14; round += 1) {
      await cancel(client, 50);
      await Promise.all(
        Array.from({ length: 50 }, () => ask(client, 'GET /empty')),
      );
    }
    await vi.waitFor(() => expect(aborted).toHaveLength(700));
    expect(client.destroyed).toBe(false);
  });

  it('sends all of a long response to a client that reads', async () => {
    const { url } = await serve();
    const answer = await ask(session(url), 'GET /text');
    expect(answer.body).toHaveLength(LONG_TEXT.length);
  });

  it('cancels a response that a client stops reading, and keeps the others', async () => {
    const { url } = await serve({}, { sendTimeout: '100ms' });
    const client = session(url);
    const stalled = ['/text', '/big'].map((path) =>
      client.request({ ':path': path }),
    );
    for (const request of stalled) {
      request.on('error', () => undefined);
    }
    await sleep(400);
    expect((await ask(client, 'GET /empty')).headers[':status']).toBe(204);
    for (const request of stalled) {
      request.resume();
    }
    await vi.waitFor(() =>
      expect(stalled.map((request) => request.rstCode)).toEqual([8, 8]),
    );
  });

  it('closes a connection that a client stops reading altogether', async () => {
    const { url } = await serve({}, { sendTimeout: '100ms' });
    const { port } = new URL(url);
    const socket = tlsConnect({
      host: '127.0.0.1',
      port: Number(port),
      servername: 'localhost',
      ca: ca(),
      ALPNProtocols: ['h2'],
    });
    socket.on('error', () => undefined);
    await once(socket, 'secureConnect');
    const windowSize = 2 ** 30;
    const settings = Buffer.alloc(6);
    settings.writeUInt16BE(4);
    settings.writeUInt32BE(windowSize, 2);
    const update = Buffer.alloc(4);
    update.writeUInt32BE(windowSize);
    const get = Buffer.from([
      0x82,
      0x87,
      0x01,
      1,
      120,
      0x04,
      5,
      ...Buffer.from('/text'),
    ]);
    socket.write('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n');
    socket.write(frame(4, 0, settings));
    socket.write(frame(8, 0, update));
    for (const stream of [1, 3, 5, 7]) {
      socket.write(frame(1, stream, get));
    }
    await sleep(800);
    let received = 0;
    socket.on('data', (chunk: Buffer) => (received += chunk.byteLength));
    await once(socket, 'close');
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThan(4 * LONG_TEXT.length);
  });
});

async function cancel(
  client: ClientHttp2Session,
  count: number,
): Promise<void> {
  await Promise.all(
    Array.from({ length: count }, async () => {
      const request = client.request({ ':path': '/until-cancelled' });
      request.on('error', () => undefined);
      const closed = new Promise((resolve) => request.once('close', resolve));
      await sleep(5);
      request.close(constants.NGHTTP2_CANCEL);
      await closed;
    }),
  );
}

function frame(type: number, stream: number, payload: Uint8Array): Buffer {
  const head = Buffer.alloc(9);
  head.writeUIntBE(payload.byteLength, 0, 3);
  head.writeUInt8(type, 3);
  head.writeUInt8(type === 1 ? 5 : 0, 4);
  head.writeUInt32BE(stream, 5);
  return Buffer.concat([head, payload]);
}
