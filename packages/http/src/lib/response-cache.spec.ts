import {
  Cache,
  currentTenant,
  inject,
  InjectionToken,
  provide,
  provideCache,
} from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  authenticated,
  cached,
  type CachedOptions,
  HttpServer,
  type Middleware,
  principal,
  provideAuth,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  redirect,
  reply,
  type RouteOptions,
  routes,
  sse,
  tenancy,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';
import { testClient, type TestClient } from '../testing.js';

const TRANSPORTS = await testTransports();
const apps: TestApplication[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const ADA = 'ada-key-0123456789';
const BOB = 'bob-key-0123456789';

type Handler = RouteOptions<
  unknown,
  '/:id',
  undefined,
  undefined,
  undefined,
  undefined
>['handler'];

async function serving(
  options: CachedOptions | readonly Middleware[],
  handler: Handler,
): Promise<TestClient> {
  const middleware = Array.isArray(options)
    ? options
    : [cached(options as CachedOptions)];
  const app = await createTestApplication({
    config: { http: { etag: true } },
    providers: [
      provideCache(),
      provideAuth(apiKeyAuth({ keys: { ada: ADA, bob: BOB } })),
      provideRoutes(
        routes('/items', { middleware }, (r) => [
          r.get('/:id', { handler }),
          r.post('/:id', { handler }),
        ]),
      ),
      provideHttp(),
    ],
  });
  apps.push(app);
  return testClient(app);
}

function counter(): { count: number; next: () => number } {
  const state = { count: 0, next: () => (state.count += 1) };
  return state;
}

describe('cached()', () => {
  it('answers from the cache, by path and query', async () => {
    const calls = counter();
    const client = await serving({}, () =>
      reply(200, { call: calls.next() }, { 'x-from': 'handler' }),
    );
    const get = async (path: string): Promise<unknown> =>
      (await client.get(path)).json();
    const first = await client.get('/items/1?b=2&a=1');
    expect(first.headers.get('age')).toBeNull();
    const again = await client.get('/items/1?a=1&b=2');
    expect(await again.json()).toEqual({ call: 1 });
    expect(again.headers.get('age')).toBe('0');
    expect(again.headers.get('x-from')).toBe('handler');
    expect(again.headers.get('content-type')).toBe('application/json');
    const etag = again.headers.get('etag') ?? '';
    expect(etag).toBe(first.headers.get('etag'));
    const unchanged = await client.get('/items/1?a=1&b=2', {
      headers: { 'if-none-match': etag },
    });
    expect(unchanged.status).toBe(304);
    expect(await get('/items/1?a=1&b=3')).toEqual({ call: 2 });
    expect(await get('/items/2')).toEqual({ call: 3 });
    await client.post('/items/2');
    expect(calls.count).toBe(4);
  });

  it('keeps text, bytes, empty bodies and redirects as they were', async () => {
    const calls = counter();
    const client = await serving({}, ({ params }) => {
      calls.next();
      switch (params.id) {
        case 'bytes':
          return new Uint8Array([0, 255]);
        case 'empty':
          return undefined;
        case 'moved':
          return redirect('/items/new', 308);
        default:
          return 'héllo';
      }
    });
    const read = async (id: string): Promise<unknown[]> => {
      const response = await client.get(`/items/${id}`);
      return [
        response.status,
        response.headers.get('content-type'),
        response.headers.get('location'),
        [...new Uint8Array(await response.arrayBuffer())],
      ];
    };
    for (const id of ['bytes', 'empty', 'moved', 'text']) {
      expect(await read(id)).toEqual(await read(id));
    }
    expect(calls.count).toBe(4);
  });

  it('keeps each principal to their own responses', async () => {
    const calls = counter();
    const client = await serving({}, () => ({
      who: principal({ optional: true })?.id,
      call: calls.next(),
    }));
    const as = async (headers: Record<string, string>): Promise<unknown> =>
      (await client.get('/items/1', { headers })).json();
    expect(await as({ 'x-api-key': ADA })).toEqual({ who: 'ada', call: 1 });
    expect(await as({ 'x-api-key': BOB })).toEqual({ who: 'bob', call: 2 });
    expect(await as({ 'x-api-key': ADA })).toEqual({ who: 'ada', call: 1 });
    expect(await as({})).toEqual({ call: 3 });
    expect(await as({})).toEqual({ call: 3 });
    expect(await as({ cookie: 'session=1' })).toEqual({ call: 4 });
    expect(await as({ cookie: 'session=1' })).toEqual({ call: 5 });
    expect(await as({ authorization: 'Basic x' })).toEqual({ call: 6 });
  });

  it('serves everyone the same when shared, once they are let in', async () => {
    const calls = counter();
    const client = await serving(
      [authenticated(), cached({ shared: true })],
      () => ({ call: calls.next() }),
    );
    for (const key of [ADA, BOB]) {
      const response = await client.get('/items/1', {
        headers: { 'x-api-key': key, cookie: 'a=1' },
      });
      expect(await response.json()).toEqual({ call: 1 });
    }
    expect((await client.get('/items/1')).status).toBe(401);
    await expect(
      serving([cached({ shared: true }), authenticated()], () => 1),
    ).rejects.toThrow('GET /items/:id would serve its cached responses');
  });

  it('refuses to cache before requests are authenticated', async () => {
    const start = async (...options: CachedOptions[]): Promise<void> => {
      const app = await createTestApplication({
        providers: [
          provideCache(),
          provideHttpMiddleware(...options.map((entry) => cached(entry))),
          provideAuth(apiKeyAuth({ keys: { ada: ADA } })),
          provideRoutes(routes('/', (r) => [r.get('/', { handler: () => 1 })])),
          provideHttp(),
        ],
      });
      apps.push(app);
    };
    await expect(start({})).rejects.toThrow('before knowing who they are for');
    await expect(start({ shared: true })).resolves.toBeUndefined();
  });

  it('tells requests apart by the headers and parameters it is given', async () => {
    const calls = counter();
    const client = await serving(
      { vary: ['Accept-Language'], query: ['page'] },
      () => calls.next(),
    );
    const get = async (query: string, language: string): Promise<unknown> => {
      const response = await client.get(`/items/1?${query}`, {
        headers: { 'accept-language': language },
      });
      expect(response.headers.get('vary')).toBe('accept-language');
      return response.json();
    };
    expect(await get('page=1&utm=a', 'en')).toBe(1);
    expect(await get('page=1&utm=b', 'en')).toBe(1);
    expect(await get('page=1', 'fr')).toBe(2);
    expect(await get('page=2', 'en')).toBe(3);
  });

  it.each<[string, Handler]>([
    ['an error', () => reply(500, 'no')],
    ['a missing page', () => reply(404, 'no')],
    ['a cookie', () => reply(200, 'x').cookie('a', 'b')],
    [
      'a private response',
      () => reply(200, 'x', { 'cache-control': 'private' }),
    ],
    ['an unnamed vary', () => reply(200, 'x', { vary: 'accept' })],
    [
      'a stream',
      () =>
        sse((events) => {
          events.close();
          return undefined;
        }),
    ],
  ])('does not keep %s', async (_name, handler) => {
    const calls = vi.fn(handler);
    const client = await serving({}, calls);
    const answers = await Promise.all([
      client.get('/items/1'),
      client.get('/items/1'),
    ]);
    await Promise.all(answers.map((answer) => answer.text()));
    expect(calls).toHaveBeenCalledTimes(2);
    expect(answers.map(({ headers }) => headers.get('age'))).toEqual([
      null,
      null,
    ]);
  });

  it('runs the handler once for requests that come together', async () => {
    const calls = counter();
    const client = await serving({}, async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return calls.next();
    });
    const answers = await Promise.all(
      Array.from({ length: 5 }, async () =>
        (await client.get('/items/1')).json(),
      ),
    );
    expect(answers).toEqual([1, 1, 1, 1, 1]);
  });

  it('clears responses by tag', async () => {
    const calls = counter();
    const client = await serving(
      { tags: ({ params }) => ['items', `item:${params['id']}`] },
      () => calls.next(),
    );
    const read = async (): Promise<unknown[]> => [
      await (await client.get('/items/a%20b')).json(),
      await (await client.get('/items/2')).json(),
    ];
    expect(await read()).toEqual([1, 2]);
    const cache = apps[0].get(Cache);
    await cache.deleteByTag('item:a b');
    expect(await read()).toEqual([3, 2]);
    await cache.deleteByTag('items');
    expect(await read()).toEqual([4, 5]);
  });

  it('serves a stale response while one request replaces it', async () => {
    const calls = counter();
    const released = vi.fn();
    const Resource = new InjectionToken<{ open: boolean }>('RESOURCE');
    const app = await createTestApplication({
      providers: [
        provideCache(),
        provideRoutes(
          routes('/slow', (r) => [
            r.get('/', {
              middleware: [cached({ ttl: '1m', staleFor: '1h' })],
              response: z.object({ call: z.number(), open: z.boolean() }),
              providers: [
                provide(Resource, {
                  useFactory: () => {
                    const resource = {
                      open: true,
                      [Symbol.dispose]: () => {
                        resource.open = false;
                        released();
                      },
                    };
                    return resource;
                  },
                }),
              ],
              handler: async () => {
                const resource = inject(Resource);
                const call = calls.next();
                await new Promise((resolve) => setTimeout(resolve, 20));
                return { call, open: resource.open };
              },
            }),
          ]),
        ),
        provideHttp(),
      ],
    });
    apps.push(app);
    const get = async (): Promise<{ age: string | null; body: unknown }> => {
      const response = await testClient(app).get('/slow');
      return { age: response.headers.get('age'), body: await response.json() };
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await get()).toEqual({ age: null, body: { call: 1, open: true } });
    vi.advanceTimersByTime(90_000);
    expect(await get()).toEqual({ age: '90', body: { call: 1, open: true } });
    expect(await get()).toEqual({ age: '90', body: { call: 1, open: true } });
    await vi.waitFor(async () =>
      expect(await get()).toEqual({ age: '0', body: { call: 2, open: true } }),
    );
    await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(2));
  });
});

describe.each(TRANSPORTS)('cached() over %s', (transport) => {
  it('refreshes after the response with the request still readable', async () => {
    const seen: unknown[] = [];
    const app = await createTestApplication({
      config: { http: { host: '127.0.0.1', port: 0, transport } },
      providers: [
        provideCache(),
        provideRoutes(
          routes('/', (r) => [
            r.get('/', {
              middleware: [cached({ ttl: '1m', staleFor: '1h' })],
              handler: async (context) => {
                await new Promise((resolve) => setTimeout(resolve, 20));
                seen.push([
                  context.signal.aborted,
                  context.request.header('x-name'),
                ]);
                return seen.length;
              },
            }),
          ]),
        ),
        provideHttp(),
      ],
    });
    apps.push(app);
    const url = `http://127.0.0.1:${app.get(HttpServer).port}/`;
    const get = async (): Promise<unknown> =>
      (await fetch(url, { headers: { 'x-name': 'ada' } })).json();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await get()).toBe(1);
    vi.advanceTimersByTime(90_000);
    expect(await get()).toBe(1);
    await vi.waitFor(async () => expect(await get()).toBe(2));
    expect(seen).toEqual([
      [false, 'ada'],
      [false, 'ada'],
    ]);
  });
});

describe('cached() with tenancy()', () => {
  const tenant = tenancy(({ request }) => request.header('x-tenant'));

  it.each([{}, { shared: true }])(
    'keeps the responses of tenants apart with %o',
    async (options) => {
      const client = await serving(
        [authenticated(), tenant, cached(options)],
        () => currentTenant(),
      );
      const get = async (name: string): Promise<string> =>
        (
          await client.get('/items/1', {
            headers: { 'x-api-key': ADA, 'x-tenant': name },
          })
        ).text();

      expect(await get('acme')).toBe('acme');
      expect(await get('globex')).toBe('globex');
      expect(await get('acme')).toBe('acme');
    },
  );

  it('refuses to answer before the tenant is known', async () => {
    await expect(
      serving([authenticated(), cached(), tenant], () => currentTenant()),
    ).rejects.toThrow('list cached() after tenancy()');
  });
});
