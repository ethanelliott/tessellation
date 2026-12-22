import { connect as connectTcp, type Socket } from 'node:net';

import {
  type Application,
  createApplication,
  inject,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
} from '../index.js';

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

  it('accepts windows longer than a timer can wait', () => {
    vi.useFakeTimers();
    using store = new MemoryRateLimitStore();
    const month = 30 * 86_400_000;
    store.hit('a', month);

    vi.advanceTimersByTime(3_600_000);
    expect(vi.getTimerCount()).toBe(1);
    expect(store.hit('a', month).count).toBe(2);
    vi.useRealTimers();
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
