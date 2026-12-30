import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { expect, it, onTestFinished } from 'vitest';

import {
  type CorsOptions,
  notFound,
  provideApiVersions,
  provideHttp,
  provideRoutes,
  routes,
  type RouteTree,
  sse,
} from '../index.js';
import { testClient, type TestClient } from '../testing.js';

const SETTINGS = 'https://settings.example.com';
const APP = 'https://app.example.com';
const OTHER = 'https://other.test';
const ok = { handler: () => 'ok' };

const tree = routes('/', (r) => [
  r.group('/oauth', { cors: { origins: ['*'], maxAge: '10m' } }, (r) => [
    r.post('/token', ok),
    r.get('/keys', ok),
    r.get('/events', { handler: () => sse(() => undefined) }),
    r.get('/broken', {
      handler: () => {
        throw notFound('Gone.');
      },
    }),
    r.put('/private', { cors: false, ...ok }),
  ]),
  r.get('/settings', {
    cors: { origins: ['https://*.example.com'], credentials: true },
    ...ok,
  }),
  r.delete('/settings', { cors: false, ...ok }),
  r.get('/account', ok),
  r.options('/account', { handler: () => 'by hand' }),
]);

async function start(
  served: RouteTree,
  origins: readonly string[] = [],
  versions?: readonly string[],
): Promise<{ app: TestApplication; client: TestClient }> {
  const app = await createTestApplication({
    providers: [
      provideRoutes(served),
      provideHttp(),
      ...(versions === undefined ? [] : [provideApiVersions({ versions })]),
    ],
    config: { http: { cors: { origins } }, logging: { level: 'silent' } },
  });
  onTestFinished(() => app.stop());
  return { app, client: testClient(app) };
}

interface Answer {
  readonly status: number;
  readonly origin: string | null;
  readonly credentials: string | null;
  readonly methods: string | null;
}

function answerOf({ status, headers }: Response): Answer {
  return {
    status,
    origin: headers.get('access-control-allow-origin'),
    credentials: headers.get('access-control-allow-credentials'),
    methods: headers.get('access-control-allow-methods'),
  };
}

const REFUSED = { origin: null, credentials: null, methods: null };

async function ask(
  client: TestClient,
  route: string,
  origin: string,
): Promise<Answer> {
  const [method = '', path = ''] = route.split(' ');
  return answerOf(await client.fetch(path, { method, headers: { origin } }));
}

async function preflight(
  client: TestClient,
  route: string,
  origin: string,
): Promise<Answer> {
  const [method = '', path = ''] = route.split(' ');
  return answerOf(
    await client.fetch(path, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': method },
    }),
  );
}

it.each([
  ['POST /oauth/token', OTHER, { origin: '*' }],
  ['GET /oauth/events', OTHER, { origin: '*' }],
  ['GET /oauth/broken', OTHER, { status: 404, origin: '*' }],
  ['GET /oauth/token', OTHER, { status: 405, origin: '*' }],
  ['PUT /oauth/private', OTHER, {}],
  ['GET /settings', SETTINGS, { origin: SETTINGS, credentials: 'true' }],
  ['GET /settings', OTHER, {}],
  ['DELETE /settings', SETTINGS, {}],
  ['GET /account', OTHER, {}],
  ['GET /nothing', OTHER, { status: 404 }],
])('answers %s from %s by its own cors', async (route, origin, expected) => {
  const { client } = await start(tree);

  expect(await ask(client, route, origin)).toEqual({
    status: 200,
    ...REFUSED,
    ...expected,
  });
});

it('answers preflights by the cors of the method that is asked for', async () => {
  const { client } = await start(tree);

  expect(await preflight(client, 'POST /oauth/token', OTHER)).toEqual({
    ...REFUSED,
    status: 204,
    origin: '*',
    methods: 'POST',
  });
  expect(await preflight(client, 'GET /settings', SETTINGS)).toEqual({
    status: 204,
    origin: SETTINGS,
    credentials: 'true',
    methods: 'GET, HEAD',
  });
  expect(await preflight(client, 'GET /settings', OTHER)).toMatchObject({
    status: 403,
    origin: null,
  });
  expect(await preflight(client, 'DELETE /settings', SETTINGS)).toEqual({
    ...REFUSED,
    status: 405,
  });
  expect(await preflight(client, 'GET /account', OTHER)).toEqual({
    ...REFUSED,
    status: 200,
  });
});

it('replaces http.cors, for the routes that have their own', async () => {
  const { client } = await start(tree, [APP]);

  expect(await ask(client, 'GET /account', APP)).toMatchObject({ origin: APP });
  expect(await ask(client, 'GET /nothing', APP)).toMatchObject({ origin: APP });
  expect(await ask(client, 'GET /oauth/keys', APP)).toMatchObject({
    origin: '*',
  });
  expect(await ask(client, 'PUT /oauth/private', APP)).toMatchObject(REFUSED);
  expect(await preflight(client, 'PUT /oauth/private', APP)).toEqual({
    ...REFUSED,
    status: 405,
  });
  expect(await preflight(client, 'GET /account', APP)).toMatchObject({
    status: 204,
    origin: APP,
  });
});

it('answers a preflight as strictly as any version of the route', async () => {
  const open: CorsOptions = { origins: ['*'] };
  const { client } = await start(
    routes('/', (r) => [
      r.get('/orders', { cors: open, ...ok }),
      r.post('/orders', { versions: { before: '2' }, cors: open, ...ok }),
      r.post('/orders', { versions: { from: '2' }, cors: false, ...ok }),
    ]),
    [],
    ['1', '2'],
  );

  expect(await preflight(client, 'POST /orders', OTHER)).toMatchObject({
    status: 405,
    origin: null,
  });
  expect(await preflight(client, 'GET /orders', OTHER)).toMatchObject({
    status: 204,
    methods: 'GET, HEAD',
  });
});

it('refuses a cors that is not valid, and says where it is', async () => {
  const withCors = (cors: CorsOptions): Promise<unknown> =>
    start(routes('/', (r) => [r.get('/open', { cors, ...ok })]));

  await expect(withCors({ origins: ['*'], credentials: true })).rejects.toThrow(
    'cors of GET /open allows any origin (*)',
  );
  await expect(withCors({ origins: ['example.com'] })).rejects.toThrow(
    'cors of GET /open is not valid',
  );
});
