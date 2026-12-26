import { once } from 'node:events';
import { connect as connectTcp, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  inject,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket as Client } from 'ws';
import { z } from 'zod';

import {
  forbidden,
  HttpServer,
  MemoryRateLimitStore,
  type Middleware,
  notFound,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  type RouteTree,
  stream,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  tree: RouteTree,
  options: { http?: Record<string, unknown>; providers?: Provider[] } = {},
): Promise<{ app: Application; server: HttpServer; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ http: { transport: 'none', ...options.http } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      ...(options.providers ?? []),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return { app, server: app.injector.get(HttpServer), logs };
}

describe('requests that used to go unanswered', () => {
  const tree = routes('/', (r) => [
    r.get('/bigint', { handler: () => ({ n: 1n }) }),
    r.get('/newline', {
      handler: () => reply(200, 'ok', { 'x-bad': 'a\r\nset-cookie: x=1' }),
    }),
    r.get('/silent', {
      middleware: [(async () => undefined) as unknown as Middleware],
      handler: () => 'never',
    }),
    r.get('/twice', {
      middleware: [
        async (_context, next) => {
          await next();
          return next();
        },
      ],
      handler: () => 'ok',
    }),
  ]);

  it.each(['/bigint', '/newline', '/silent', '/twice'])(
    'answers %s with a problem 500',
    async (path) => {
      const { server } = await start(tree);

      const response = await server.request({ path });

      expect(response.status).toBe(500);
      expect(response.headers['content-type']).toBe('application/problem+json');
      expect(response.headers['x-bad']).toBeUndefined();
    },
  );

  it('logs why the response could not be sent', async () => {
    const { server, logs } = await start(tree);

    await server.request({ path: '/newline' });

    const failure = logs.find(
      (record) =>
        record.message === 'Could not send the response; sent a 500 instead',
    );
    expect(String(failure?.fields['err'])).toContain('x-bad');
  });
});

describe('error replies', () => {
  it('keeps problem details when the route declares a schema for the status', async () => {
    const tree = routes('/', (r) => [
      r.get('/items/:id', {
        response: {
          200: z.object({ id: z.string() }),
          404: z.object({ message: z.string() }),
        },
        handler: () => {
          throw notFound('No such item.');
        },
      }),
    ]);
    const { server } = await start(tree);

    const response = await server.request({ path: '/items/1' });

    expect(response.status).toBe(404);
    expect(response.json()).toMatchObject({
      status: 404,
      title: 'Not Found',
      detail: 'No such item.',
    });
  });

  it('lets outer middleware see errors from inner middleware as replies', async () => {
    const seen: number[] = [];
    const tree = routes('/', (r) => [
      r.get('/guarded', {
        middleware: [
          async (_context, next) => {
            const response = await next();
            seen.push(response.status);
            return response.header('x-outer', 'yes');
          },
          () => {
            throw forbidden('Not you.');
          },
        ],
        handler: () => 'secret',
      }),
    ]);
    const { server } = await start(tree);

    const response = await server.request({ path: '/guarded' });

    expect(seen).toEqual([403]);
    expect(response.status).toBe(403);
    expect(response.headers['x-outer']).toBe('yes');
  });
});

describe('MemoryRateLimitStore', () => {
  it('holds at most maxKeys keys, dropping the oldest', () => {
    using store = new MemoryRateLimitStore({ maxKeys: 2 });
    store.hit('a', 60_000);
    store.hit('a', 60_000);
    store.hit('b', 60_000);
    store.hit('c', 60_000);

    expect(store.hit('a', 60_000).count).toBe(1);
    expect(store.hit('c', 60_000).count).toBe(2);
  });

  it('makes room for many keys at once, so a full store stays fast', () => {
    using store = new MemoryRateLimitStore({ maxKeys: 1000 });
    for (let key = 0; key <= 1000; key += 1) {
      store.hit(`k${key}`, 60_000);
    }

    expect(store.size).toBe(991);
    expect(store.hit('k1000', 60_000).count).toBe(2);
  });
});

describe('over a socket', () => {
  async function listen(
    tree: RouteTree,
    http: Record<string, unknown> = {},
  ): Promise<Awaited<ReturnType<typeof start>> & { base: string }> {
    const started = await start(tree, {
      http: { transport: 'node', port: 0, host: '127.0.0.1', ...http },
    });
    return { ...started, base: `127.0.0.1:${started.server.port}` };
  }

  function connect(url: string): Promise<Client> {
    const client = new Client(url);
    clients.push(client);
    return new Promise((resolve, reject) => {
      client.once('open', () => resolve(client));
      client.once('error', reject);
    });
  }

  async function keepAlive(base: string): Promise<Socket> {
    const [host, port] = base.split(':') as [string, string];
    const socket = connectTcp(Number(port), host);
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(`GET /health HTTP/1.1\r\nhost: ${host}\r\n\r\n`);
    await new Promise((resolve) => socket.once('data', resolve));
    return socket;
  }

  describe.each(TRANSPORTS)(
    'a body the %s transport cannot read',
    (transport) => {
      const unhandled: unknown[] = [];
      const record = (error: unknown): void => void unhandled.push(error);

      beforeEach(() => {
        unhandled.length = 0;
        process.on('unhandledRejection', record);
      });
      afterEach(() => {
        process.off('unhandledRejection', record);
      });

      const pause: Middleware = async (_context, next) => {
        await sleep(50);
        return next();
      };
      const tree = routes('/', { middleware: [pause] }, (r) => [
        r.get('/health', { handler: () => 'ok' }),
        r.post('/read', { body: z.object({}), handler: () => 'ok' }),
        r.post('/ignored', { handler: () => 'ok' }),
      ]);

      async function post(
        base: string,
        { path, head, body }: { path: string; head: string; body: string },
      ): Promise<Socket> {
        const [host, port] = base.split(':') as [string, string];
        const socket = connectTcp(Number(port), host);
        socket.on('error', () => undefined);
        await once(socket, 'connect');
        socket.write(
          `POST ${path} HTTP/1.1\r\nhost: ${host}\r\ncontent-type: application/json\r\n${head}\r\n\r\n${body}`,
        );
        return socket;
      }

      it.each(['/read', '/ignored'])(
        'survives a client that disconnects while %s is waiting on middleware',
        async (path) => {
          const { app, base } = await listen(tree, { transport });
          const socket = await post(base, {
            path,
            head: 'content-length: 100',
            body: '{',
          });
          await sleep(20);

          socket.destroy();
          await sleep(100);

          expect(unhandled).toEqual([]);
          expect(await app.injector.get(MetricsRegistry).render()).toContain(
            'http_requests_in_flight 0',
          );
          expect((await fetch(`http://${base}/health`)).status).toBe(200);
        },
      );

      it('fails a body the client stops sending with client_disconnected', async () => {
        const { base, logs } = await listen(tree, { transport });
        const socket = await post(base, {
          path: '/read',
          head: 'content-length: 100',
          body: '{',
        });
        await sleep(100);

        socket.destroy();
        await sleep(50);

        expect(logs.filter(({ level }) => level === 'error')).toEqual([]);
      });

      it('survives a chunked body over the limit that no handler reads', async () => {
        const { base } = await listen(tree, { transport, bodyLimit: '1kb' });
        const socket = await post(base, {
          path: '/ignored',
          head: 'transfer-encoding: chunked',
          body: `800\r\n${'x'.repeat(0x800)}\r\n0\r\n\r\n`,
        });
        await sleep(100);

        expect(unhandled).toEqual([]);
        expect((await fetch(`http://${base}/health`)).status).toBe(200);
        socket.destroy();
      });
    },
  );

  it('closes idle keep-alive connections after http.keepAliveTimeout', async () => {
    const tree = routes('/', (r) => [
      r.get('/health', { handler: () => 'ok' }),
    ]);
    const short = await listen(tree, { keepAliveTimeout: '100ms' });
    const long = await listen(tree);

    const closing = await keepAlive(short.base);
    const staying = await keepAlive(long.base);
    const closed = await Promise.race([
      new Promise((resolve) => closing.once('close', () => resolve(true))),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);

    expect(closed).toBe(true);
    expect(staying.destroyed).toBe(false);
    staying.destroy();
  });

  it('answers 256 requests at once on a connection, and closes it at more', async () => {
    let started = 0;
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const tree = routes('/', (r) => [
      r.get('/health', { handler: () => 'ok' }),
      r.get('/slow', {
        handler: async () => {
          started += 1;
          await gate.promise;
          return 'done';
        },
      }),
    ]);
    const { base } = await listen(tree);
    const ask = async (count: number): Promise<Socket> => {
      const socket = await keepAlive(base);
      socket.on('error', () => undefined);
      socket.write('GET /slow HTTP/1.1\r\nhost: x\r\n\r\n'.repeat(count));
      return socket;
    };

    const greedy = await ask(1000);
    await once(greedy.resume(), 'close');
    expect(started).toBeLessThanOrEqual(256);

    started = 0;
    const patient = await ask(256);
    await expect.poll(() => started).toBe(256);
    let answers = '';
    patient.on('data', (chunk) => (answers += String(chunk)));
    gate.resolve();
    await expect.poll(() => answers.split('done').length - 1).toBe(256);
    expect(patient.destroyed).toBe(false);
    patient.write('GET /health HTTP/1.1\r\nhost: x\r\n\r\n');
    await expect.poll(() => answers.endsWith('ok')).toBe(true);
    patient.destroy();
  });

  it('closes the connection of a client that stops reading, after http.sendTimeout', async () => {
    const size = 30_000_000;
    const tree = routes('/', (r) => [
      r.get('/health', { handler: () => 'ok' }),
      r.get('/text', { handler: () => 'x'.repeat(size) }),
      r.get('/stream', {
        handler: () =>
          stream(
            (async function* () {
              for (let sent = 0; sent < size; sent += 100_000) {
                yield 'x'.repeat(100_000);
              }
            })(),
          ),
      }),
      r.get('/quiet', {
        handler: () =>
          stream(
            (async function* () {
              yield 'a';
              await sleep(400);
              yield 'b';
            })(),
          ),
      }),
    ]);
    const { base } = await listen(tree, { sendTimeout: '100ms' });
    const readLate = async (path: string): Promise<number> => {
      const socket = await keepAlive(base);
      socket.pause();
      socket.removeAllListeners('data');
      socket.on('error', () => undefined);
      socket.write(`GET ${path} HTTP/1.1\r\nhost: x\r\n\r\n`);
      await sleep(600);
      let received = 0;
      socket.on('data', (chunk: Buffer) => (received += chunk.byteLength));
      socket.resume();
      await once(socket, 'close');
      return received;
    };

    const received = await Promise.all(['/text', '/stream'].map(readLate));
    expect(Math.max(...received)).toBeLessThan(size);
    const quiet = await fetch(`http://${base}/quiet`);
    expect(await quiet.text()).toBe('ab');

    const reused = await keepAlive(base);
    reused.write('GET /text HTTP/1.1\r\nhost: x\r\n\r\n');
    let read = 0;
    reused.on('data', (chunk: Buffer) => (read += chunk.byteLength));
    await expect.poll(() => read).toBeGreaterThan(size);
    await sleep(300);
    expect(reused.destroyed).toBe(false);
    reused.destroy();
  });

  it('closes a WebSocket that sends too large a message, and keeps serving', async () => {
    const tree = routes('/', (r) => [
      r.get('/health', { handler: () => 'ok' }),
      r.websocket('/echo', { message: (socket, data) => socket.send(data) }),
    ]);
    const { base } = await listen(tree, { websocket: { maxPayload: '1kb' } });
    const client = await connect(`ws://${base}/echo`);
    const closed = new Promise<number>((resolve) =>
      client.once('close', resolve),
    );

    client.send('x'.repeat(4096));

    expect(await closed).toBe(1009);
    expect((await fetch(`http://${base}/health`)).status).toBe(200);
  });

  it('keeps route providers alive until the WebSocket closes', async () => {
    const events: string[] = [];
    class Session implements Disposable {
      readonly id = Math.random();
      [Symbol.dispose](): void {
        events.push('disposed');
      }
    }
    const tree = routes('/', (r) => [
      r.websocket('/session', {
        providers: [Session],
        message: (socket) => {
          inject(Session);
          events.push('message');
          socket.send('ok');
        },
      }),
    ]);
    const { base } = await listen(tree);
    const client = await connect(`ws://${base}/session`);
    const answered = new Promise((resolve) => client.once('message', resolve));

    client.send('hi');
    await answered;
    expect(events).toEqual(['message']);

    client.close();
    await expect.poll(() => events).toEqual(['message', 'disposed']);
  });

  it('aborts in-flight requests after drainTimeout on shutdown', async () => {
    const reasons: string[] = [];
    let entered!: () => void;
    const handling = new Promise<void>((resolve) => (entered = resolve));
    const tree = routes('/', (r) => [
      r.get('/slow', {
        handler: async ({ signal }) => {
          entered();
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          reasons.push((signal.reason as Error).name);
          return 'stopped';
        },
      }),
    ]);
    const { app, base, logs } = await listen(tree, { drainTimeout: '50ms' });
    const request = Promise.allSettled([fetch(`http://${base}/slow`)]);
    await handling;

    const began = Date.now();
    await app.stop();

    expect(reasons).toEqual(['AbortError']);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(
      logs.some(
        (record) =>
          record.message === 'In-flight requests did not finish; aborting them',
      ),
    ).toBe(true);
    await request;
  });
});
