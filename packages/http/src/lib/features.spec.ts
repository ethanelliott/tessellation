import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  brotliDecompressSync,
  gunzipSync,
  zstdDecompressSync,
} from 'node:zlib';

import {
  type Application,
  createApplication,
  DestroyRef,
  inject,
  interruptible,
  LOG_SINK,
  Logger,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
  retry,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  HttpServer,
  MemoryRateLimitStore,
  type Middleware,
  provideAuth,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  RATE_LIMIT_STORE,
  rateLimit,
  reply,
  routes,
  type RouteTree,
  upload,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';
import { negotiateEncoding } from './accept-encoding.js';
import { compileRoutes } from './compile.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  transport: string,
  trees: RouteTree[],
  options: {
    config?: Record<string, unknown>;
    providers?: Provider[];
    middleware?: Middleware[];
  } = {},
): Promise<{ app: Application; url: string; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', transport, ...options.config },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      ...(options.providers ?? []),
      provideHttpMiddleware(...(options.middleware ?? [])),
      provideRoutes(...trees),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return {
    app,
    url: `http://127.0.0.1:${app.injector.get(HttpServer).port}`,
    logs,
  };
}

function rawGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    httpGet(url, { headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
    }).on('error', reject);
  });
}

const big = {
  items: Array.from({ length: 200 }, (_, i) => ({
    id: i,
    name: `item number ${i}`,
  })),
};
const bigJson = JSON.stringify(big);

const tree = routes('/', (r) => [
  r.get('/hello', { handler: () => ({ hello: 'world' }) }),
  r.get('/big', { handler: () => big }),
  r.get('/log', {
    handler: async () => {
      const log = inject(Logger).child('handler');
      await Promise.resolve();
      log.info('inside the handler');
      return { ok: true };
    },
  }),
]);

describe('negotiateEncoding', () => {
  const negotiate = (accept: string | undefined): string | undefined =>
    negotiateEncoding(accept, ['zstd', 'br', 'gzip']);

  it('picks the most preferred encoding the client accepts', () => {
    expect(negotiate('gzip, deflate, br, zstd')).toBe('zstd');
    expect(negotiate('gzip, br')).toBe('br');
    expect(negotiate('gzip')).toBe('gzip');
    expect(negotiate('identity')).toBeUndefined();
    expect(negotiate(undefined)).toBeUndefined();
  });

  it('honours quality values and wildcards', () => {
    expect(negotiate('br;q=0.5, gzip;q=1')).toBe('gzip');
    expect(negotiate('br;q=0, gzip')).toBe('gzip');
    expect(negotiate('*')).toBe('zstd');
    expect(negotiate('*;q=0')).toBeUndefined();
    expect(negotiateEncoding('br, gzip', ['gzip'])).toBe('gzip');
  });
});

describe('MemoryRateLimitStore', () => {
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

  it('counts per key in fixed windows', async () => {
    const store = new MemoryRateLimitStore();
    expect(store.hit('a', 30).count).toBe(1);
    expect(store.hit('a', 30).count).toBe(2);
    expect(store.hit('b', 30).count).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(store.hit('a', 30).count).toBe(1);

    store[Symbol.dispose]();
    expect(store.size).toBe(0);
  });

  it('rejects invalid limits', () => {
    expect(() => rateLimit({ limit: 0, window: 1000 })).toThrow(
      'positive limit and window',
    );
  });
});

describe.each(TRANSPORTS)('HTTP features over %s', (transport) => {
  describe('request ids', () => {
    it('generates ids, returns them, and tags logs with them', async () => {
      const { url, logs } = await start(transport, [tree], {
        config: { accessLog: true },
      });

      const response = await fetch(`${url}/log`);
      const id = response.headers.get('x-request-id');

      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      const handlerLog = logs.find(
        (record) => record.message === 'inside the handler',
      );
      const accessLog = logs.find((record) => record.message === 'Request');
      expect(handlerLog?.fields['requestId']).toBe(id);
      expect(accessLog?.fields['requestId']).toBe(id);
    });

    it('keeps valid incoming ids and replaces invalid ones', async () => {
      const { url } = await start(transport, [tree]);

      const kept = await fetch(`${url}/hello`, {
        headers: { 'x-request-id': 'abc-123' },
      });
      const replaced = await fetch(`${url}/hello`, {
        headers: { 'x-request-id': 'bad id!' },
      });

      expect(kept.headers.get('x-request-id')).toBe('abc-123');
      expect(replaced.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('can use another header or be turned off', async () => {
      const custom = await start(transport, [tree], {
        config: { requestId: { header: 'X-Trace-Id' } },
      });
      expect(
        (await fetch(`${custom.url}/hello`)).headers.get('x-trace-id'),
      ).not.toBeNull();

      const off = await start(transport, [tree], {
        config: { requestId: { enabled: false } },
      });
      expect(
        (await fetch(`${off.url}/hello`)).headers.get('x-request-id'),
      ).toBeNull();
    });
  });

  describe('signals and timeouts', () => {
    it('aborts the signal when the client disconnects', async () => {
      const aborted = Promise.withResolvers<string>();
      const entered: PromiseWithResolvers<void> = Promise.withResolvers();
      const slow = routes('/slow', (r) => [
        r.get('/', {
          handler: async ({ signal }) => {
            signal.addEventListener('abort', () =>
              aborted.resolve((signal.reason as Error).name),
            );
            entered.resolve();
            await new Promise((resolve) => setTimeout(resolve, 2000));
            return null;
          },
        }),
      ]);
      const { url } = await start(transport, [slow]);
      const client = new AbortController();

      const request = fetch(`${url}/slow`, { signal: client.signal }).catch(
        (error: unknown) => error,
      );
      await entered.promise;
      client.abort();
      expect(await request).toMatchObject({ name: 'AbortError' });

      expect(await aborted.promise).toBe('AbortError');
    });

    it('says nothing of an interrupted request when the client left', async () => {
      const entered: PromiseWithResolvers<void> = Promise.withResolvers();
      const reports = routes('/reports', (r) => [
        r.get('/yearly', {
          handler: ({ signal }) =>
            interruptible(signal, () => {
              entered.resolve();
              return retry(
                () => {
                  throw new Error('Not ready.');
                },
                { delay: '1h' },
              );
            }),
        }),
      ]);
      const seen = Promise.withResolvers<number>();
      const { url, logs } = await start(transport, [reports], {
        middleware: [
          async (_context, next) => {
            const answer = await next();
            seen.resolve(answer.status);
            return answer;
          },
        ],
      });
      const client = new AbortController();
      const request = fetch(`${url}/reports/yearly`, {
        signal: client.signal,
      }).catch((error: unknown) => error);
      await entered.promise;
      client.abort();
      expect(await request).toMatchObject({ name: 'AbortError' });
      expect(await seen.promise).toBe(499);
      expect(logs.filter(({ level }) => level === 'error')).toEqual([]);
    });

    it('logs a request once that its timeout interrupted', async () => {
      const ended = Promise.withResolvers<unknown>();
      const reports = routes('/reports', (r) => [
        r.get('/yearly', {
          handler: ({ signal }) => {
            const report = interruptible(signal, () =>
              retry(
                () => {
                  throw new Error('Not ready.');
                },
                { delay: '1h' },
              ),
            );
            report.catch(ended.resolve);
            return report;
          },
        }),
      ]);
      const { url, logs } = await start(transport, [reports], {
        config: { requestTimeout: 50 },
      });
      expect((await fetch(`${url}/reports/yearly`)).status).toBe(503);
      expect(await ended.promise).toMatchObject({ name: 'TimeoutError' });
      await sleep(1);
      expect(
        logs
          .filter(({ level }) => level === 'error')
          .map(({ message }) => message),
      ).toEqual(['Request failed']);
    });

    it('answers 503 after the timeout and aborts the signal', async () => {
      const reason = Promise.withResolvers<string>();
      let destroyed = false;
      class Scoped {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyed = true;
          });
        }
      }
      const finish: PromiseWithResolvers<void> = Promise.withResolvers();
      const slow = routes('/slow', { providers: [Scoped] }, (r) => [
        r.get('/', {
          handler: async ({ signal }) => {
            inject(Scoped);
            signal.addEventListener('abort', () =>
              reason.resolve((signal.reason as Error).name),
            );
            await finish.promise;
            return null;
          },
        }),
        r.get('/fast', { handler: () => 'fast' }),
      ]);
      const { url, logs } = await start(transport, [slow], {
        config: { requestTimeout: 50 },
      });

      const response = await fetch(`${url}/slow`);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        detail: 'The request timed out.',
      });
      expect(await reason.promise).toBe('TimeoutError');
      expect(
        logs.some((record) => record.message === 'Request timed out'),
      ).toBe(true);

      expect(destroyed).toBe(false);
      finish.resolve();
      await expect.poll(() => destroyed).toBe(true);

      expect(await (await fetch(`${url}/slow/fast`)).text()).toBe('fast');
    });

    it('takes the timeout of the route or its group instead', async () => {
      const wait = {
        handler: async (): Promise<string> => {
          await new Promise((resolve) => setTimeout(resolve, 150));
          return 'done';
        },
      };
      const tree = routes('/', (r) => [
        r.get('/global', wait),
        r.get('/long', { requestTimeout: '10s', ...wait }),
        r.get('/endless', { requestTimeout: 0, ...wait }),
        r.get('/longest', { requestTimeout: '100d', ...wait }),
        r.group('/group', { requestTimeout: '10s' }, (r) => [
          r.get('/', wait),
          r.get('/short', { requestTimeout: 20, ...wait }),
        ]),
        r.group('/short', { requestTimeout: 20 }, (r) => [
          r.post('/upload', { body: upload(), ...wait }),
          r.post('/short-upload', {
            requestTimeout: 20,
            body: upload(),
            ...wait,
          }),
        ]),
      ]);
      const { url, logs } = await start(transport, [tree], {
        config: { requestTimeout: 50 },
      });
      const status = async (path: string, method = 'GET'): Promise<number> =>
        (await fetch(`${url}${path}`, { method })).status;

      expect(
        await Promise.all([
          status('/global'),
          status('/long'),
          status('/endless'),
          status('/longest'),
          status('/group'),
          status('/group/short'),
          status('/short/upload', 'POST'),
          status('/short/short-upload', 'POST'),
        ]),
      ).toEqual([503, 200, 200, 200, 200, 503, 200, 503]);
      expect(
        logs
          .filter(({ message }) => message === 'Request timed out')
          .map(({ fields }) => fields['timeoutMs']),
      ).toEqual([20, 20, 50]);
      expect(() =>
        compileRoutes([
          routes('/api', { requestTimeout: 'soon' as never }, () => []),
        ]),
      ).toThrow('Invalid requestTimeout of /api "soon"');
    });

    it('times handlers out after 30s by default, but not uploads', async () => {
      const { app } = await start(transport, [tree]);
      expect(app.injector.get(HttpServer).settings.requestTimeout).toBe(30_000);

      const uploads = routes('/upload', (r) => [
        r.post('/', {
          body: upload(),
          handler: async ({ body }) => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return { bytes: (await body.bytes()).byteLength };
          },
        }),
      ]);
      const { url } = await start(transport, [uploads], {
        config: { requestTimeout: 50 },
      });
      const response = await fetch(`${url}/upload`, {
        method: 'POST',
        body: 'hello',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ bytes: 5 });
    });
  });

  describe('security headers', () => {
    it('adds safe defaults without overriding the handler', async () => {
      const custom = routes('/framed', (r) => [
        r.get('/', {
          handler: () => ({ ok: true }),
          middleware: [
            async (_context, next) =>
              (await next()).header('x-frame-options', 'SAMEORIGIN'),
          ],
        }),
      ]);
      const { url } = await start(transport, [tree, custom]);

      const response = await fetch(`${url}/hello`);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('strict-transport-security')).toBeNull();
      expect(
        (await fetch(`${url}/framed`)).headers.get('x-frame-options'),
      ).toBe('SAMEORIGIN');
      expect(
        (await fetch(`${url}/nope`)).headers.get('x-content-type-options'),
      ).toBe('nosniff');
    });

    it('is configurable', async () => {
      const { url } = await start(transport, [tree], {
        config: {
          securityHeaders: {
            hsts: '180d',
            contentSecurityPolicy: "default-src 'none'",
          },
        },
      });
      const response = await fetch(`${url}/hello`);

      expect(response.headers.get('strict-transport-security')).toBe(
        'max-age=15552000; includeSubDomains',
      );
      expect(response.headers.get('content-security-policy')).toBe(
        "default-src 'none'",
      );

      const off = await start(transport, [tree], {
        config: { securityHeaders: { enabled: false } },
      });
      expect(
        (await fetch(`${off.url}/hello`)).headers.get('x-content-type-options'),
      ).toBeNull();
    });
  });

  describe('compression', () => {
    it('compresses with the negotiated encoding', async () => {
      const { url } = await start(transport, [tree], {
        config: { compression: { enabled: true } },
      });
      const decompress = {
        gzip: gunzipSync,
        br: brotliDecompressSync,
        zstd: zstdDecompressSync,
      } as const;

      for (const encoding of ['gzip', 'br', 'zstd'] as const) {
        const response = await rawGet(`${url}/big`, {
          'accept-encoding': encoding,
        });
        expect(response.headers['content-encoding']).toBe(encoding);
        expect(response.headers['vary']).toBe('Accept-Encoding');
        expect(response.body.byteLength).toBeLessThan(bigJson.length / 3);
        expect(decompress[encoding](response.body).toString()).toBe(bigJson);
      }
    });

    it('leaves small, unaccepted and disabled responses alone', async () => {
      const { url } = await start(transport, [tree], {
        config: { compression: { enabled: true, encodings: 'gzip' } },
      });

      const small = await rawGet(`${url}/hello`, { 'accept-encoding': 'gzip' });
      expect(small.headers['content-encoding']).toBeUndefined();
      expect(small.headers['vary']).toBe('Accept-Encoding');

      const unaccepted = await rawGet(`${url}/big`, {
        'accept-encoding': 'br',
      });
      expect(unaccepted.headers['content-encoding']).toBeUndefined();
      expect(unaccepted.body.toString()).toBe(bigJson);

      const off = await start(transport, [tree]);
      expect(
        (await rawGet(`${off.url}/big`, { 'accept-encoding': 'gzip' })).headers[
          'content-encoding'
        ],
      ).toBeUndefined();
    });

    it('compresses static assets once', async () => {
      const { url } = await start(transport, [tree], {
        config: { compression: { enabled: true }, docs: { enabled: true } },
      });

      const first = await rawGet(`${url}/docs/swagger-ui-bundle.js`, {
        'accept-encoding': 'br',
      });
      const started = performance.now();
      const second = await rawGet(`${url}/docs/swagger-ui-bundle.js`, {
        'accept-encoding': 'br',
      });

      expect(first.headers['content-encoding']).toBe('br');
      expect(second.body.equals(first.body)).toBe(true);
      expect(performance.now() - started).toBeLessThan(50);
    });
  });

  describe('rate limiting', () => {
    it('limits every route from config, with standard headers', async () => {
      const { url } = await start(transport, [tree], {
        config: { rateLimits: { global: { limit: 2, window: '1m' } } },
      });

      const first = await fetch(`${url}/hello`);
      expect(first.headers.get('ratelimit-limit')).toBe('2');
      expect(first.headers.get('ratelimit-remaining')).toBe('1');
      expect(Number(first.headers.get('ratelimit-reset'))).toBeGreaterThan(55);

      await fetch(`${url}/hello`);
      const limited = await fetch(`${url}/hello`);
      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).toBe(
        limited.headers.get('ratelimit-reset'),
      );
      expect(limited.headers.get('ratelimit-remaining')).toBe('0');
      expect(await limited.json()).toMatchObject({
        title: 'Too Many Requests',
      });
    });

    it('counts the addresses of an IPv6 network as one client', async () => {
      const { url } = await start(transport, [tree], {
        config: {
          trustProxy: 1,
          rateLimits: { global: { limit: 1, window: '1m' } },
        },
      });
      const from = async (ip: string): Promise<number> =>
        (await fetch(`${url}/hello`, { headers: { 'x-forwarded-for': ip } }))
          .status;

      expect(await from('2001:db8:1:2::1')).toBe(200);
      expect(await from('2001:db8:1:2::2')).toBe(429);
      expect(await from('2001:db8:1:3::1')).toBe(200);
    });

    it('counts by principal, falling back to the IP, and cannot be dodged with made-up keys', async () => {
      const limited = routes(
        '/limited',
        {
          middleware: [rateLimit({ limit: 1, window: '1m', by: 'principal' })],
        },
        (r) => [r.get('/', { handler: () => 'ok' })],
      );
      const { url } = await start(transport, [limited], {
        providers: [
          provideAuth(apiKeyAuth({ keys: { ada: 'key-a', grace: 'key-g' } })),
        ],
      });
      const as = (key?: string): Promise<Response> =>
        fetch(`${url}/limited`, {
          headers: key === undefined ? {} : { 'x-api-key': key },
        });

      expect((await as('key-a')).status).toBe(200);
      expect((await as('key-g')).status).toBe(200);
      expect((await as('key-a')).status).toBe(429);
      expect((await as('made-up-1')).status).toBe(401);
      expect((await as()).status).toBe(200);
      expect((await as()).status).toBe(429);
    });

    it('refuses a global limit by principal, which runs before authentication', async () => {
      await expect(
        start(transport, [tree], {
          config: { rateLimits: { global: { limit: 1, by: 'principal' } } },
        }),
      ).rejects.toThrow('counts by ip only');
    });

    it('applies per-route limits, keyed by client IP behind trusted proxies', async () => {
      const login = routes('/login', (r) => [
        r.post('/', {
          middleware: [rateLimit({ limit: 1, window: 60_000, name: 'login' })],
          handler: () => ({ ok: true }),
        }),
      ]);
      const { url, app } = await start(transport, [tree, login], {
        config: { trustProxy: 1 },
      });
      const from = (ip: string): Promise<Response> =>
        fetch(`${url}/login`, {
          method: 'POST',
          headers: { 'x-forwarded-for': `spoofed, ${ip}` },
        });

      expect((await from('203.0.113.1')).status).toBe(200);
      expect((await from('203.0.113.1')).status).toBe(429);
      expect((await from('203.0.113.2')).status).toBe(200);
      expect((await fetch(`${url}/hello`)).status).toBe(200);

      const store = app.injector.get(RATE_LIMIT_STORE);
      assert(store instanceof MemoryRateLimitStore);
      expect(store.size).toBe(2);
      await app.stop();
      expect(store.size).toBe(0);
    });

    it('lets config override a named limit from code', async () => {
      const login = routes('/login', (r) => [
        r.post('/', {
          middleware: [rateLimit({ limit: 1, window: 60_000, name: 'login' })],
          handler: () => ({ ok: true }),
        }),
      ]);
      const { url } = await start(transport, [tree, login], {
        config: { rateLimits: { login: { limit: 2, by: 'principal' } } },
        providers: [
          provideAuth(apiKeyAuth({ keys: { a: 'key-a', b: 'key-b' } })),
        ],
      });
      const as = (key: string): Promise<Response> =>
        fetch(`${url}/login`, {
          method: 'POST',
          headers: { 'x-api-key': key },
        });

      const first = await as('key-a');
      expect(first.headers.get('ratelimit-limit')).toBe('2');
      expect((await as('key-a')).status).toBe(200);
      expect((await as('key-a')).status).toBe(429);
      expect((await as('key-b')).status).toBe(200);
    });

    it('counts each route on its own without a name', async () => {
      const limited = rateLimit({ limit: 1, window: 60_000 });
      const pair = routes('/pair', { middleware: [limited] }, (r) => [
        r.get('/a', { handler: () => 'a' }),
        r.get('/b', { handler: () => 'b' }),
      ]);
      const { url } = await start(transport, [tree, pair]);

      expect((await fetch(`${url}/pair/a`)).status).toBe(200);
      expect((await fetch(`${url}/pair/b`)).status).toBe(200);
      expect((await fetch(`${url}/pair/a`)).status).toBe(429);
    });

    it('refuses a zero window in config', async () => {
      await expect(
        start(transport, [tree], {
          config: { rateLimits: { login: { window: '0s' } } },
        }),
      ).rejects.toThrow(
        'http.rateLimits.login.window must be longer than zero.',
      );
    });
  });

  it('reports the most restrictive of nested limits', async () => {
    const strict = routes('/strict', (r) => [
      r.get('/', {
        middleware: [rateLimit({ limit: 2, window: 60_000, name: 'strict' })],
        handler: () => null,
      }),
    ]);
    const { url } = await start(transport, [tree, strict], {
      config: { rateLimits: { global: { limit: 100 } } },
    });

    const first = await fetch(`${url}/strict`);
    expect(first.headers.get('ratelimit-limit')).toBe('2');
    expect(first.headers.get('ratelimit-remaining')).toBe('1');

    await fetch(`${url}/strict`);
    const limited = await fetch(`${url}/strict`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('ratelimit-limit')).toBe('2');
    expect(limited.headers.get('ratelimit-remaining')).toBe('0');

    expect((await fetch(`${url}/hello`)).headers.get('ratelimit-limit')).toBe(
      '100',
    );
  });

  describe('global middleware', () => {
    it('runs in provider order, across modules', async () => {
      const order: string[] = [];
      const mark =
        (name: string): Middleware =>
        (_context, next) => {
          order.push(name);
          return next();
        };
      const { url } = await start(transport, [tree], {
        providers: [
          provideHttpMiddleware(mark('module a'), mark('module b')),
          provideHttpMiddleware(mark('app')),
        ],
      });

      await fetch(`${url}/hello`);

      expect(order).toEqual(['module a', 'module b', 'app']);
    });
  });
});

describe.each(TRANSPORTS)('ETags over %s', (transport) => {
  it('answers 304 when If-None-Match matches a generated ETag', async () => {
    const { url } = await start(transport, [tree], { config: { etag: true } });

    const first = await fetch(`${url}/big`);
    const tag = first.headers.get('etag');
    expect(tag).toMatch(/^W\/"[\w-]+"$/);

    const cached = await fetch(`${url}/big`, {
      headers: { 'if-none-match': tag ?? '' },
    });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe('');
    expect(cached.headers.get('etag')).toBe(tag);

    const changed = await fetch(`${url}/big`, {
      headers: { 'if-none-match': 'W/"other"' },
    });
    expect(changed.status).toBe(200);
  });

  it('honours ETags set by handlers even when generation is off', async () => {
    const versioned = routes('/doc', (r) => [
      r.get('/', { handler: () => reply(200, { v: 3 }, { etag: '"v3"' }) }),
    ]);
    const { url } = await start(transport, [tree, versioned], {
      config: { docs: { enabled: true } },
    });

    expect(
      (await fetch(`${url}/doc`, { headers: { 'if-none-match': 'W/"v3"' } }))
        .status,
    ).toBe(304);
    expect((await fetch(`${url}/hello`)).headers.get('etag')).toBeNull();
    const asset = await fetch(`${url}/docs/swagger-ui.css`);
    expect(
      (
        await fetch(`${url}/docs/swagger-ui.css`, {
          headers: { 'if-none-match': asset.headers.get('etag') ?? '' },
        })
      ).status,
    ).toBe(304);
  });
});

describe('in-process requests', () => {
  it('runs the full pipeline without a socket', async () => {
    const echo = routes('/echo', (r) => [
      r.post('/', {
        body: z.object({ name: z.string() }),
        middleware: [rateLimit({ limit: 1, window: 60_000, name: 'echo' })],
        handler: ({ body, request }) => ({ hello: body.name, id: request.id }),
      }),
    ]);
    const app = createApplication({
      providers: [
        provideConfigValues({ http: { transport: 'none' } }),
        provideRoutes(tree, echo),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const server = app.injector.get(HttpServer);

    expect(server.port).toBeUndefined();
    expect(server.transport).toBe('none');

    const response = await server.request({
      method: 'POST',
      path: '/echo?x=1',
      headers: { 'X-Request-Id': 'test-1' },
      json: { name: 'Ada' },
    });
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ hello: 'Ada', id: 'test-1' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');

    expect(
      (
        await server.request({
          method: 'POST',
          path: '/echo',
          json: { name: 'x' },
        })
      ).status,
    ).toBe(429);
    expect(
      (await server.request({ path: '/echo', method: 'POST', json: {} }))
        .status,
    ).toBe(429);
    expect((await server.request({ path: '/nope' })).json()).toMatchObject({
      status: 404,
    });
    expect(
      (await server.request({ method: 'HEAD', path: '/hello' })).text(),
    ).toBe('');
  });

  it('refuses requests before the server starts', () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ http: { transport: 'none' } }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    apps.push(app);

    expect(() =>
      app.injector.get(HttpServer).request({ path: '/hello' }),
    ).toThrow('has not started');
  });
});
