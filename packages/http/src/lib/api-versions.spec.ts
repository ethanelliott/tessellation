import { provideCache } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createClient } from '../client.js';
import {
  type ApiVersionsOptions,
  cached,
  HttpServer,
  provideApiVersions,
  provideHttp,
  provideRoutes,
  type RouteOptions,
  routes,
  type VersionRange,
} from '../index.js';
import { testClient, type TestClient } from '../testing.js';

const apps: TestApplication[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const VERSIONS = ['2026-01-01', '2026-05-01', '2026-10-01'];
const [FIRST, SECOND, THIRD] = VERSIONS;

type Tree = Parameters<typeof provideRoutes>[0];

async function serving(
  tree: Tree,
  versions: ApiVersionsOptions = { versions: VERSIONS },
  http: Record<string, unknown> = {},
): Promise<TestClient> {
  const app = await createTestApplication({
    config: { http },
    providers: [
      provideCache(),
      provideApiVersions(versions),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  return testClient(app);
}

function says(
  text: string,
  versions?: VersionRange,
): RouteOptions<unknown, '/', undefined, undefined, undefined, undefined> {
  return {
    handler: () => text,
    ...(versions === undefined ? {} : { versions }),
  };
}

const orders = routes('/orders', (r) => [
  r.get('/', says('old', { before: SECOND })),
  r.get('/', says('new', { from: SECOND })),
  r.post('/', says('created', { from: THIRD })),
  r.group('/legacy', { versions: { before: THIRD } }, (r) => [
    r.get('/', says('legacy')),
    r.get('/middle', says('middle', { from: SECOND })),
  ]),
  r.get('/version', { handler: ({ request }) => request.apiVersion }),
]);

describe('provideApiVersions()', () => {
  it('follows the events of the version the typed client asks for', async () => {
    const feed = routes('/feed', (r) => [
      r.events('/', {
        versions: { before: SECOND },
        events: { note: z.string() },
        open: (events) => {
          events.send({ event: 'note', data: 'old' });
        },
      }),
      r.events('/', {
        versions: { from: SECOND },
        events: { note: z.string() },
        open: (events) => {
          events.send({ event: 'note', data: 'new' });
        },
      }),
    ]);
    const app = await createTestApplication({
      config: { http: { transport: 'node', port: 0, host: '127.0.0.1' } },
      providers: [
        provideApiVersions({ versions: VERSIONS }),
        provideRoutes(feed),
        provideHttp(),
      ],
    });
    apps.push(app);
    const { port } = app.injector.get(HttpServer);
    const first = async (version: string): Promise<string | undefined> => {
      const client = createClient<typeof feed>(`http://127.0.0.1:${port}`, {
        headers: { 'api-version': version },
      });
      for await (const { data } of client.events('/feed')) {
        return data;
      }
      return undefined;
    };

    expect(await first(VERSIONS[0] ?? '')).toBe('old');
    expect(await first(VERSIONS[2] ?? '')).toBe('new');
  });

  it('answers with the route of the version that is asked for', async () => {
    const client = await serving(orders);
    const get = async (path: string, version?: string): Promise<unknown> => {
      const response = await client.get(path, {
        headers: version === undefined ? {} : { 'api-version': version },
      });
      expect(response.headers.get('vary')).toContain('api-version');
      expect(response.headers.get('api-version')).toBe(version ?? FIRST);
      return response.ok ? await response.text() : response.status;
    };
    expect(await get('/orders')).toBe('old');
    expect(await get('/orders', FIRST)).toBe('old');
    expect(await get('/orders', SECOND)).toBe('new');
    expect(await get('/orders', THIRD)).toBe('new');
    expect(await get('/orders/version', THIRD)).toBe(THIRD);
    expect(await get('/orders/version')).toBe(FIRST);
    expect(await get('/orders/legacy', SECOND)).toBe('legacy');
    expect(await get('/orders/legacy', THIRD)).toBe(404);
    expect(await get('/orders/legacy/middle', FIRST)).toBe(404);
    expect(await get('/orders/legacy/middle', SECOND)).toBe('middle');
  });

  it('refuses unknown versions, and methods a version does not have', async () => {
    const client = await serving(orders);
    const unknown = await client.get('/orders', {
      headers: { 'api-version': '1999' },
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({
      code: 'unknown_api_version',
      detail: `There is no version "1999" of this API. Its versions are ${VERSIONS.join(', ')}.`,
    });
    const early = await client.post('/orders');
    expect(early.status).toBe(405);
    expect(early.headers.get('allow')).toBe('GET, HEAD');
    const late = await client.post('/orders', undefined, {
      headers: { 'api-version': THIRD },
    });
    expect(late.status).toBe(200);
  });

  it('takes another header and default', async () => {
    const client = await serving(orders, {
      versions: VERSIONS,
      header: 'X-Version',
      default: THIRD,
    });
    expect(await (await client.get('/orders')).text()).toBe('new');
    const first = await client.get('/orders', {
      headers: { 'x-version': FIRST },
    });
    expect(await first.text()).toBe('old');
  });

  it('allows the methods of every version in a preflight', async () => {
    const client = await serving(
      orders,
      { versions: VERSIONS },
      {
        cors: { origins: 'https://app.test' },
      },
    );
    const response = await client.fetch('/orders', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.test',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'api-version',
      },
    });
    expect(response.headers.get('access-control-allow-methods')).toBe(
      'GET, HEAD, POST',
    );
  });

  it('keeps the cached responses of versions apart', async () => {
    const client = await serving(
      routes('/', { middleware: [cached()] }, (r) => [
        r.get('/', says('old', { before: SECOND })),
        r.get('/', says('new', { from: SECOND })),
      ]),
    );
    for (const [version, text] of [
      [FIRST, 'old'],
      [SECOND, 'new'],
      [FIRST, 'old'],
    ]) {
      const response = await client.get('/', {
        headers: { 'api-version': version },
      });
      expect(await response.text()).toBe(text);
    }
  });

  it('says on start what is wrong with the versions', async () => {
    const only = (versions: VersionRange): Tree =>
      routes('/', (r) => [r.get('/', says('x', versions))]);
    await expect(serving(only({ from: '2025' }))).rejects.toThrow(
      expect.objectContaining({
        message: 'API version 2026-01-01 cannot be served.',
        cause: expect.objectContaining({
          message: `GET / names the API version "2025", which is not one of ${VERSIONS.join(', ')}.`,
        }),
      }),
    );
    await expect(
      serving(only({ from: THIRD, before: SECOND })),
    ).rejects.toThrow('cannot be served');
    await expect(
      serving(
        routes('/', (r) => [
          r.get('/', says('a')),
          r.get('/', says('b', { from: THIRD })),
        ]),
      ),
    ).rejects.toThrow('API version 2026-10-01 cannot be served.');
    for (const versions of [[], ['1', '1'], ['a b']]) {
      await expect(serving(orders, { versions })).rejects.toThrow(
        'API version',
      );
    }
  });

  it('needs provideApiVersions() for routes with versions', async () => {
    const app = createTestApplication({
      providers: [provideRoutes(orders), provideHttp()],
    });
    await expect(app).rejects.toThrow(
      'GET /orders has versions, but the API has none: add provideApiVersions() to providers.',
    );
  });

  it('has an OpenAPI document for each version', async () => {
    const client = await serving(
      orders,
      {
        versions: VERSIONS,
        deprecated: { [FIRST]: { since: '2026-05-01' } },
      },
      { docs: { enabled: true } },
    );
    const document = async (path: string): Promise<unknown> =>
      (await client.get(`/docs${path}`)).json();
    expect(await document('/openapi.json')).toEqual(
      await document(`/versions/${THIRD}/openapi.json`),
    );
    const third = await document(`/versions/${THIRD}/openapi.json`);
    expect(third).toMatchObject({
      info: { version: THIRD },
      paths: {
        '/orders': {
          post: {
            parameters: [
              {
                name: 'api-version',
                in: 'header',
                required: true,
                schema: { enum: [THIRD] },
              },
            ],
          },
        },
      },
    });
    const first = await document(`/versions/${FIRST}/openapi.json`);
    expect(first).toMatchObject({
      paths: {
        '/orders': {
          get: { deprecated: true, parameters: [{ required: false }] },
        },
        '/orders/legacy': {},
      },
    });
    expect(third).not.toHaveProperty(['paths', '/orders/legacy']);
    expect(first).not.toHaveProperty(['paths', '/orders', 'post']);
    expect(await (await client.get('/docs')).text()).toContain(
      `{"url":"/docs/versions/${THIRD}/openapi.json","name":"${THIRD}"}`,
    );
    expect((await client.get('/docs/versions/1/openapi.json')).status).toBe(
      404,
    );
  });
});

describe('deprecated', () => {
  it('tells clients when a route goes away', async () => {
    const client = await serving(
      routes('/', (r) => [
        r.get('/', {
          deprecated: {
            since: '2026-10-01',
            sunset: new Date('2027-01-01'),
            link: 'https://docs.test/new',
          },
          query: z.object({ page: z.coerce.number().optional() }),
          handler: () => 'x',
        }),
        r.get('/flag', { deprecated: true, handler: () => 'x' }),
      ]),
      {
        versions: VERSIONS,
        deprecated: { [FIRST]: { since: '2026-05-01' } },
      },
    );
    const headers = async (
      path: string,
      version: string,
    ): Promise<(string | null)[]> => {
      const response = await client.get(path, {
        headers: { 'api-version': version },
      });
      return ['deprecation', 'sunset', 'link'].map((name) =>
        response.headers.get(name),
      );
    };
    const own = [
      '@1790812800',
      'Fri, 01 Jan 2027 00:00:00 GMT',
      '<https://docs.test/new>; rel="deprecation"',
    ];
    expect(await headers('/', THIRD)).toEqual(own);
    expect(await headers('/', FIRST)).toEqual(own);
    expect(await headers('/?page=x', THIRD)).toEqual(own);
    expect(await headers('/flag', THIRD)).toEqual([null, null, null]);
    expect(await headers('/flag', FIRST)).toEqual(['@1777593600', null, null]);
  });

  it('refuses a date it cannot read', async () => {
    await expect(
      serving(
        routes('/', (r) => [
          r.get('/', { deprecated: { since: 'soon' }, handler: () => 'x' }),
        ]),
      ),
    ).rejects.toThrow('GET / is deprecated with "soon", which is not a date.');
  });
});
