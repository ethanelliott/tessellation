import {
  type Application,
  createApplication,
  DestroyRef,
  inject,
  InjectionToken,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import {
  created,
  HttpRequest,
  HttpServer,
  type Middleware,
  noContent,
  notFound,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  reply,
  routes,
  type RouteTree,
  upload,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

interface Started {
  app: Application;
  url: string;
  logs: LogRecord[];
}

async function start(
  transport: string,
  trees: RouteTree[],
  options: {
    config?: Record<string, unknown>;
    providers?: Provider[];
    prefix?: string;
    middleware?: Middleware[];
  } = {},
): Promise<Started> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', transport, ...options.config },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideHttpMiddleware(...(options.middleware ?? [])),
      provideRoutes(...trees),
      provideHttp({ prefix: options.prefix }),
      ...(options.providers ?? []),
    ],
  });
  apps.push(app);
  await app.start();
  const port = app.injector.get(HttpServer).port;
  return { app, url: `http://127.0.0.1:${port}`, logs };
}

const UserId = z.object({ userId: z.uuid() });
const ID = '0b6f3a1e-4a2c-4c8e-9b1d-2f3e4a5b6c7d';

const userRoutes = routes('/users', (r) => [
  r.get('/', {
    query: z.object({ page: z.coerce.number().int().min(1).default(1) }),
    handler: ({ query }) => ({ page: query.page }),
  }),
  r.post('/', {
    body: z.object({ name: z.string().min(1) }),
    response: { 201: z.object({ id: z.string(), name: z.string() }) },
    handler: ({ body }) => created({ id: ID, name: body.name }, `/users/${ID}`),
  }),
  r.group('/:userId', { params: UserId }, (r) => [
    r.get('/', { handler: ({ params }) => ({ id: params.userId }) }),
    r.delete('/', { handler: () => noContent() }),
    r.group('/posts', (r) => [
      r.get('/:postId', {
        params: z.object({ postId: z.coerce.number().int() }),
        handler: ({ params }) => ({
          userId: params.userId,
          postId: params.postId,
        }),
      }),
    ]),
  ]),
]);

describe.each(TRANSPORTS)('HTTP over %s', (transport) => {
  it('serves JSON from a handler', async () => {
    const { url } = await start(transport, [userRoutes]);

    const response = await fetch(`${url}/users/${ID}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ id: ID });
  });

  it('validates params at every level and keeps their types', async () => {
    const { url } = await start(transport, [userRoutes]);

    expect(await (await fetch(`${url}/users/${ID}/posts/7`)).json()).toEqual({
      userId: ID,
      postId: 7,
    });

    const invalid = await fetch(`${url}/users/not-a-uuid/posts/x`);
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('content-type')).toBe(
      'application/problem+json',
    );
    const body = (await invalid.json()) as {
      issues: { in: string; path: string }[];
    };
    expect(body).toMatchObject({ title: 'Bad Request', status: 400 });
    expect(body.issues.map((issue) => `${issue.in}:${issue.path}`)).toEqual([
      'params:userId',
      'params:postId',
    ]);
  });

  it('lists no more than 100 issues, each of a limited length', async () => {
    const tree = routes('/orders', (r) => [
      r.post('/', {
        body: z.record(z.string(), z.array(z.object({ id: z.string() }))),
        handler: () => 'ok',
      }),
    ]);
    const { url } = await start(transport, [tree]);
    const key = 'k'.repeat(100_000);
    const invalid = await fetch(`${url}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [key]: Array.from({ length: 5000 }, () => ({})) }),
    });
    expect(invalid.status).toBe(400);
    const text = await invalid.text();
    expect(text.length).toBeLessThan(100_000);
    const body = JSON.parse(text) as { detail: string; issues: unknown[] };
    expect(body.issues).toHaveLength(100);
    expect(body.detail).toContain('(and 4999 more)');
  });

  it('waits for schemas that validate asynchronously', async () => {
    const free = z.string().refine(async (value) => value !== 'taken', {
      error: 'Already taken',
    });
    const tree = routes('/orgs', (r) => [
      r.group(
        '/:org',
        { params: z.object({ org: z.string().min(2) }) },
        (r) => [
          r.group('/:team', { params: z.object({ team: free }) }, (r) => [
            r.post('/:member', {
              params: z.object({ member: z.coerce.number().int() }),
              query: z.object({ tag: free.optional() }),
              body: z.object({ handle: free }),
              handler: ({ params, query, body }) => ({ params, query, body }),
            }),
          ]),
        ],
      ),
    ]);
    const { url } = await start(transport, [tree]);
    const post = (path: string, handle: string): Promise<Response> =>
      fetch(`${url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle }),
      });

    const ok = await post('/orgs/acme/core/7?tag=x', 'ada');
    expect(await ok.json()).toEqual({
      params: { org: 'acme', team: 'core', member: 7 },
      query: { tag: 'x' },
      body: { handle: 'ada' },
    });

    const invalid = await post('/orgs/acme/taken/x?tag=taken', 'taken');
    expect(invalid.status).toBe(400);
    const { issues } = (await invalid.json()) as {
      issues: { in: string; path: string; message: string }[];
    };
    expect(issues.map((issue) => `${issue.in}:${issue.path}`)).toEqual([
      'params:team',
      'params:member',
      'query:tag',
      'body:handle',
    ]);
    expect(issues[0]?.message).toBe('Already taken');
  });

  it('decodes params', async () => {
    const tree = routes('/echo', (r) => [
      r.get('/:value', { handler: ({ params }) => params }),
    ]);
    const { url } = await start(transport, [tree]);

    expect(await (await fetch(`${url}/echo/a%20b%2Fc`)).json()).toEqual({
      value: 'a b/c',
    });
  });

  it('parses and validates the query string', async () => {
    const raw = routes('/raw', (r) => [
      r.get('/', { handler: ({ query }) => query }),
    ]);
    const { url } = await start(transport, [userRoutes, raw]);

    expect(await (await fetch(`${url}/users?page=3`)).json()).toEqual({
      page: 3,
    });
    expect(await (await fetch(`${url}/users`)).json()).toEqual({ page: 1 });
    expect((await fetch(`${url}/users?page=0`)).status).toBe(400);
    expect(
      await (await fetch(`${url}/raw?a=1&a=2&b=x+y&c=%C3%A9&d`)).json(),
    ).toEqual({
      a: ['1', '2'],
      b: 'x y',
      c: 'é',
      d: '',
    });
  });

  it('validates JSON bodies', async () => {
    const { url } = await start(transport, [userRoutes]);
    const post = (body: string, type = 'application/json'): Promise<Response> =>
      fetch(`${url}/users`, {
        method: 'POST',
        body,
        headers: { 'content-type': type },
      });

    const ok = await post(JSON.stringify({ name: 'Ada' }));
    expect(ok.status).toBe(201);
    expect(ok.headers.get('location')).toBe(`/users/${ID}`);
    expect(await ok.json()).toEqual({ id: ID, name: 'Ada' });

    const invalid = await post(JSON.stringify({ name: '' }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      issues: [{ in: 'body', path: 'name' }],
    });

    expect((await post('{ nope')).status).toBe(400);
    expect(
      (await post('name=Ada', 'application/x-www-form-urlencoded')).status,
    ).toBe(415);
    expect((await fetch(`${url}/users`, { method: 'POST' })).status).toBe(400);
  });

  it('rejects bodies over the limit', async () => {
    const { url } = await start(transport, [userRoutes], {
      config: { bodyLimit: '1kb' },
    });

    const response = await fetch(`${url}/users`, {
      method: 'POST',
      body: JSON.stringify({ name: 'x'.repeat(2000) }),
      headers: { 'content-type': 'application/json' },
    });

    expect(response.status).toBe(413);
  });

  it('takes the body limit of the route or its group instead', async () => {
    const Text = z.object({ text: z.string() });
    const length = {
      handler: ({ body }: { body: { text: string } }) => body.text.length,
    };
    const tree = routes('/', (r) => [
      r.post('/global', { body: Text, ...length }),
      r.post('/large', { bodyLimit: '4kb', body: Text, ...length }),
      r.post('/small', { bodyLimit: 100, body: Text, ...length }),
      r.group('/group', { bodyLimit: '4kb' }, (r) => [
        r.post('/', { body: Text, ...length }),
        r.post('/small', { bodyLimit: 100, body: Text, ...length }),
        r.post('/upload', {
          body: upload(),
          handler: async ({ body }) => (await body.bytes()).byteLength,
        }),
        r.post('/small-upload', {
          body: upload({ limit: 100 }),
          handler: async ({ body }) => (await body.bytes()).byteLength,
        }),
      ]),
    ]);
    const { url } = await start(transport, [tree], {
      config: { bodyLimit: '1kb' },
    });
    const post = async (path: string, size: number): Promise<number> => {
      const response = await fetch(url + path, {
        method: 'POST',
        body: JSON.stringify({ text: 'x'.repeat(size) }),
        headers: { 'content-type': 'application/json' },
      });
      await response.arrayBuffer();
      return response.status;
    };

    await expect(post('/global', 2000)).resolves.toBe(413);
    await expect(post('/large', 2000)).resolves.toBe(200);
    await expect(post('/large', 5000)).resolves.toBe(413);
    await expect(post('/small', 200)).resolves.toBe(413);
    await expect(post('/group', 2000)).resolves.toBe(200);
    await expect(post('/group/small', 200)).resolves.toBe(413);
    await expect(post('/group/upload', 2000)).resolves.toBe(200);
    await expect(post('/group/small-upload', 200)).resolves.toBe(413);
  });

  it('answers 404, 405 and HEAD', async () => {
    const { url } = await start(transport, [userRoutes]);

    const missing = await fetch(`${url}/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      title: 'Not Found',
      status: 404,
    });

    const wrongMethod = await fetch(`${url}/users`, { method: 'PUT' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('allow')).toBe('GET, HEAD, POST');

    const head = await fetch(`${url}/users/${ID}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(
      String(JSON.stringify({ id: ID }).length),
    );
    expect(await head.text()).toBe('');

    expect((await fetch(`${url}/users/${ID}/`)).status).toBe(200);
  });

  it('sends replies, text and empty responses', async () => {
    const tree = routes('/r', (r) => [
      r.get('/text', { handler: () => 'hello' }),
      r.get('/html', {
        handler: () => reply(200, '<p>hi</p>', { 'Content-Type': 'text/html' }),
      }),
      r.get('/empty', { handler: () => undefined }),
      r.get('/null', { handler: () => null }),
    ]);
    const { url } = await start(transport, [tree]);

    const text = await fetch(`${url}/r/text`);
    expect(text.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await text.text()).toBe('hello');

    expect((await fetch(`${url}/r/html`)).headers.get('content-type')).toBe(
      'text/html',
    );

    const empty = await fetch(`${url}/r/empty`);
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');

    expect(await (await fetch(`${url}/r/null`)).text()).toBe('null');
  });

  it('turns errors into problem details', async () => {
    const tree = routes('/fail', (r) => [
      r.get('/http', {
        handler: () => {
          throw notFound('No such widget', {
            details: { widget: 7 },
            headers: { 'x-why': 'gone' },
          });
        },
      }),
      r.get('/crash', {
        handler: async () => {
          await Promise.resolve();
          throw new Error('secret internals');
        },
      }),
    ]);
    const { url, logs } = await start(transport, [tree]);

    const http = await fetch(`${url}/fail/http`);
    expect(http.status).toBe(404);
    expect(http.headers.get('x-why')).toBe('gone');
    expect(await http.json()).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'not_found',
      detail: 'No such widget',
      widget: 7,
      instance: '/fail/http',
      requestId: http.headers.get('x-request-id'),
    });

    const crash = await fetch(`${url}/fail/crash`);
    expect(crash.status).toBe(500);
    expect(await crash.text()).not.toContain('secret');
    const logged = logs.find((record) => record.message === 'Unhandled error');
    expect(logged?.fields).toMatchObject({
      method: 'GET',
      route: '/fail/crash',
    });
  });

  it('runs middleware in order, inherited from groups', async () => {
    const order: string[] = [];
    const tag =
      (name: string): Middleware =>
      async (_context, next) => {
        order.push(`${name} in`);
        const response = await next();
        order.push(`${name} out`);
        return response.header(`x-${name}`, 'yes');
      };
    const tree = routes('/m', { middleware: [tag('group')] }, (r) => [
      r.get('/', {
        middleware: [tag('route')],
        handler: () => order.push('handler'),
      }),
    ]);
    const { url } = await start(transport, [tree], {
      middleware: [tag('global')],
    });

    const response = await fetch(`${url}/m`);

    expect(order).toEqual([
      'global in',
      'group in',
      'route in',
      'handler',
      'route out',
      'group out',
      'global out',
    ]);
    expect(response.headers.get('x-global')).toBe('yes');
    expect(response.headers.get('x-route')).toBe('yes');
  });

  it('lets middleware answer early and see error replies', async () => {
    const auth: Middleware = (context, next) =>
      context.request.header('authorization') === 'secret'
        ? next()
        : reply(401, { error: 'no' });
    const statuses: number[] = [];
    const observe: Middleware = async (_context, next) => {
      const response = await next();
      statuses.push(response.status);
      return response;
    };
    const tree = routes('/secure', { middleware: [observe, auth] }, (r) => [
      r.get('/', {
        handler: () => {
          throw notFound();
        },
      }),
    ]);
    const { url } = await start(transport, [tree]);

    expect((await fetch(`${url}/secure`)).status).toBe(401);
    expect(
      (await fetch(`${url}/secure`, { headers: { authorization: 'secret' } }))
        .status,
    ).toBe(404);
    expect(statuses).toEqual([401, 404]);
  });

  it('creates request-scoped providers once per request', async () => {
    let created = 0;
    let destroyed = 0;
    class CurrentUser {
      readonly name = inject(HttpRequest).header('x-user') ?? 'anonymous';
      constructor() {
        created += 1;
        inject(DestroyRef).onDestroy(() => {
          destroyed += 1;
        });
      }
    }
    const requireUser: Middleware = (_context, next) => {
      inject(CurrentUser);
      return next();
    };
    const tree = routes(
      '/me',
      { providers: [CurrentUser], middleware: [requireUser] },
      (r) => [
        r.get('/', { handler: () => ({ name: inject(CurrentUser).name }) }),
      ],
    );
    const { url } = await start(transport, [tree]);

    expect(
      await (await fetch(`${url}/me`, { headers: { 'x-user': 'ada' } })).json(),
    ).toEqual({
      name: 'ada',
    });
    expect(await (await fetch(`${url}/me`)).json()).toEqual({
      name: 'anonymous',
    });
    expect(created).toBe(2);
    await expect.poll(() => destroyed).toBe(2);
  });

  it('resolves app services from handlers', async () => {
    const GREETING = new InjectionToken<string>('GREETING');
    class Greeter {
      readonly greeting = inject(GREETING);
    }
    const tree = routes('/greet', (r) => [
      r.get('/:name', {
        handler: ({ params }) => `${inject(Greeter).greeting}, ${params.name}`,
      }),
    ]);
    const { url } = await start(transport, [tree], {
      providers: [provide(GREETING, { useValue: 'Hello' })],
    });

    expect(await (await fetch(`${url}/greet/Ada`)).text()).toBe('Hello, Ada');
  });

  it('injects after awaits in middleware and handlers', async () => {
    class CurrentUser {
      readonly name = inject(HttpRequest).header('x-user') ?? 'anonymous';
    }
    const tag: Middleware = async (_context, next) => {
      const response = await next();
      return response.header('x-seen-by', inject(CurrentUser).name);
    };
    const tree = routes(
      '/me',
      { providers: [CurrentUser], middleware: [tag] },
      (r) => [
        r.get('/', {
          handler: async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return { name: inject(CurrentUser).name };
          },
        }),
      ],
    );
    const { url } = await start(transport, [tree]);

    const response = await fetch(`${url}/me`, {
      headers: { 'x-user': 'ada' },
    });

    expect(await response.json()).toEqual({ name: 'ada' });
    expect(response.headers.get('x-seen-by')).toBe('ada');
  });

  it('applies a prefix', async () => {
    const { url } = await start(transport, [userRoutes], { prefix: '/api/v1' });

    expect((await fetch(`${url}/api/v1/users/${ID}`)).status).toBe(200);
    expect((await fetch(`${url}/users/${ID}`)).status).toBe(404);
  });

  it('logs requests when access logging is on', async () => {
    const { url, logs } = await start(transport, [userRoutes], {
      config: { accessLog: true },
    });

    await fetch(`${url}/users/${ID}?x=1`);

    expect(
      logs.find((record) => record.message === 'Request')?.fields,
    ).toMatchObject({
      method: 'GET',
      path: `/users/${ID}`,
      route: '/users/:userId',
      status: 200,
    });
  });

  it('lets in-flight requests finish on shutdown', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const entered: PromiseWithResolvers<void> = Promise.withResolvers();
    const tree = routes('/slow', (r) => [
      r.get('/', {
        handler: async () => {
          entered.resolve();
          await gate.promise;
          return { done: true };
        },
      }),
    ]);
    const { app, url } = await start(transport, [tree]);

    const pending = fetch(`${url}/slow`);
    await entered.promise;
    const stopped = app.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    gate.resolve();

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('connection')).toBe('close');
    expect(await response.json()).toEqual({ done: true });
    await stopped;
    await expect(fetch(`${url}/slow`)).rejects.toThrow();
  });

  it('sends only the properties declared in the response schema', async () => {
    const tree = routes('/account', (r) => [
      r.get('/', {
        response: z.object({ id: z.string(), email: z.string() }),
        handler: () =>
          ({ id: '1', email: 'ada@example.com', passwordHash: 'secret' }) as {
            id: string;
            email: string;
          },
      }),
    ]);
    const { url } = await start(transport, [tree]);

    expect(await (await fetch(`${url}/account`)).json()).toEqual({
      id: '1',
      email: 'ada@example.com',
    });
  });

  it('serves Swagger UI and the OpenAPI document', async () => {
    const { url } = await start(transport, [userRoutes], {
      config: {
        docs: { enabled: true, title: 'Users <API>', version: '3.0.0' },
      },
    });

    const page = await fetch(`${url}/docs`);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Users &lt;API&gt;</title>');
    expect(html).toContain('/docs/swagger-ui-bundle.js');

    const spec = (await (await fetch(`${url}/docs/openapi.json`)).json()) as {
      info: unknown;
      paths: Record<string, unknown>;
    };
    expect(spec.info).toEqual({ title: 'Users <API>', version: '3.0.0' });
    expect(Object.keys(spec.paths)).toContain('/users/{userId}/posts/{postId}');
    expect(
      Object.keys(spec.paths).some((path) => path.startsWith('/docs')),
    ).toBe(false);

    const asset = await fetch(`${url}/docs/swagger-ui-bundle.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toBe(
      'text/javascript; charset=utf-8',
    );
    expect((await asset.arrayBuffer()).byteLength).toBeGreaterThan(100_000);
    expect((await fetch(`${url}/docs/nope.js`)).status).toBe(404);
  });

  it('moves or disables the docs through config', async () => {
    const moved = await start(transport, [userRoutes], {
      config: { docs: { enabled: true, path: '/api-docs' } },
    });
    expect((await fetch(`${moved.url}/api-docs`)).status).toBe(200);
    expect((await fetch(`${moved.url}/api-docs/openapi.json`)).status).toBe(
      200,
    );
    expect((await fetch(`${moved.url}/docs`)).status).toBe(404);

    const unset = await start(transport, [userRoutes]);
    expect((await fetch(`${unset.url}/docs`)).status).toBe(404);

    const off = await start(transport, [userRoutes], {
      config: { docs: { enabled: 'false' } },
    });
    expect((await fetch(`${off.url}/docs`)).status).toBe(404);
  });

  it('handles CORS preflights and adds CORS headers to every response', async () => {
    const { url } = await start(transport, [userRoutes], {
      config: {
        cors: {
          origins: 'https://app.example.com, https://*.preview.example.com',
          maxAge: '10m',
        },
      },
    });
    const origin = 'https://pr-42.preview.example.com';

    const preflight = await fetch(`${url}/users`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(preflight.headers.get('access-control-allow-methods')).toBe(
      'GET, HEAD, POST',
    );
    expect(preflight.headers.get('access-control-allow-headers')).toBe(
      'content-type',
    );
    expect(preflight.headers.get('access-control-max-age')).toBe('600');

    const ok = await fetch(`${url}/users/${ID}`, { headers: { origin } });
    expect(ok.headers.get('access-control-allow-origin')).toBe(origin);
    expect(ok.headers.get('vary')).toBe('Origin');

    const error = await fetch(`${url}/nope`, { headers: { origin } });
    expect(error.status).toBe(404);
    expect(error.headers.get('access-control-allow-origin')).toBe(origin);

    const foreign = await fetch(`${url}/users`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.dev',
        'access-control-request-method': 'GET',
      },
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();

    const unknownPath = await fetch(`${url}/nope`, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'GET' },
    });
    expect(unknownPath.status).toBe(404);
  });

  it('sends no CORS headers unless origins are configured', async () => {
    const { url } = await start(transport, [userRoutes]);

    const response = await fetch(`${url}/users/${ID}`, {
      headers: { origin: 'https://app.example.com' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(
      (
        await fetch(`${url}/users`, {
          method: 'OPTIONS',
          headers: {
            origin: 'https://app.example.com',
            'access-control-request-method': 'GET',
          },
        })
      ).status,
    ).toBe(405);
  });

  it('reports the transport in use', async () => {
    const { app } = await start(transport, [userRoutes]);

    expect(app.injector.get(HttpServer).transport).toBe(transport);
  });
});

describe('route types', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('types params from paths, schemas and enclosing groups', () => {
    routes('/a/:a', (r) => [
      r.group('/b/:b', { params: z.object({ b: z.coerce.number() }) }, (r) => [
        r.get('/c/:c', {
          handler: ({ params }) => {
            expectTypeOf(params).toEqualTypeOf<{
              a: string;
              b: number;
              c: string;
            }>();
            return params;
          },
        }),
      ]),
      r.get('/files/*rest', {
        handler: ({ params }) => {
          expectTypeOf(params).toEqualTypeOf<{ a: string; rest: string }>();
          return null;
        },
      }),
    ]);
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('types query, body and response', () => {
    routes('/x', (r) => [
      r.post('/', {
        query: z.object({ q: z.string().optional() }),
        body: z.object({ n: z.number() }),
        response: z.object({ ok: z.boolean() }),
        handler: ({ query, body }) => {
          expectTypeOf(query).toEqualTypeOf<{ q?: string | undefined }>();
          expectTypeOf(body).toEqualTypeOf<{ n: number }>();
          return { ok: true };
        },
      }),
      r.get('/raw', {
        handler: ({ query, body }) => {
          expectTypeOf(query).toEqualTypeOf<
            Record<string, string | string[]>
          >();
          expectTypeOf(body).toEqualTypeOf<undefined>();
          return null;
        },
      }),
      r.get('/wrong', {
        response: z.object({ ok: z.boolean() }),
        // @ts-expect-error the handler must return the response schema's type
        handler: () => ({ ok: 'yes' }),
      }),
    ]);
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('allows only the statuses a route declares', () => {
    const Item = z.object({ id: z.string() });
    const Problem = z.object({ title: z.string() });
    routes('/statuses', (r) => [
      r.post('/declared', {
        response: { 201: Item, 409: Problem },
        handler: () => created({ id: 'a' }),
      }),
      r.post('/conflict', {
        response: { 201: Item, 409: Problem },
        handler: () => reply(409, { title: 'taken' }),
      }),
      r.post('/bodiless', {
        response: { 201: Item },
        handler: () => noContent(),
      }),
      r.post('/plain-200', {
        response: Item,
        // @ts-expect-error a single schema declares 200, not 201
        handler: () => created({ id: 'a' }),
      }),
      r.post('/plain', {
        response: { 201: Item, 409: Problem },
        handler: () => ({ id: 'a' }),
      }),
      r.post('/ambiguous', {
        response: { 201: Item, 202: Item },
        // @ts-expect-error it could be either
        handler: () => ({ id: 'a' }),
      }),
      r.get('/maybe', {
        response: Item,
        // @ts-expect-error there may be nothing to send
        handler: (): { id: string } | undefined => undefined,
      }),
      r.delete('/nothing', {
        response: { 409: Problem },
        handler: () => undefined,
      }),
      r.post('/undeclared', {
        response: { 409: Problem },
        // @ts-expect-error no 2xx body is declared
        handler: () => ({ id: 'a' }),
      }),
      r.post('/wrong-body', {
        response: { 201: Item, 409: Problem },
        // @ts-expect-error a 409 sends a Problem
        handler: () => reply(409, { id: 'a' }),
      }),
    ]);
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('checks that placed trees get the params they expect', () => {
    const posts = routes('/posts', { parentParams: ['userId'] }, (r) => [
      r.get('/', { handler: ({ params }) => params.userId }),
    ]);

    routes('/users/:userId', () => [posts]);
    // @ts-expect-error /orgs/:orgId does not provide userId
    routes('/orgs/:orgId', () => [posts]);
  });
});

describe('an application without provideHttp()', () => {
  it('says to add provideHttp() when the server is injected', () => {
    const app = createApplication({ providers: [] });

    expect(() => app.get(HttpServer)).toThrow(
      'Add provideHttp() to providers: it registers the "http" section.',
    );
  });
});
