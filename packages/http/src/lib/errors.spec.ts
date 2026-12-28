import {
  type Application,
  createApplication,
  inject,
  InjectionToken,
  Injector,
  LOG_SINK,
  Logger,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
  provideTracing,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  authenticated,
  conflict,
  HttpError,
  type HttpOptions,
  HttpServer,
  mapError,
  notFound,
  provideAuth,
  provideErrorMappers,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  rateLimit,
  routes,
  type RouteTree,
} from '../index.js';
import { compileRoutes } from './compile.js';
import type { CorsPolicy } from './cors.js';
import { HttpEngine } from './engine.js';
import { dispatch } from './testing.js';

const Problem = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  causes: z.array(z.record(z.string(), z.unknown())).optional(),
});

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  { routes: trees, ...options }: HttpOptions & { routes: RouteTree[] },
  extra: { config?: Record<string, unknown>; providers?: Provider[] } = {},
): Promise<{ server: HttpServer; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { transport: 'none' },
        logging: { level: 'debug' },
        ...extra.config,
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideAuth(apiKeyAuth({ keys: {} })),
      ...(extra.providers ?? []),
      provideRoutes(...trees),
      provideHttp(options),
    ],
  });
  apps.push(app);
  await app.start();
  return { server: app.injector.get(HttpServer), logs };
}

class OrderNotFound extends Error {
  constructor(readonly id: string) {
    super(`order ${id} is not in the orders table`);
  }
}

class Orders {
  find(id: string): never {
    throw new OrderNotFound(id);
  }
}

interface ProblemCase {
  readonly method: string;
  readonly path: string;
  readonly json?: unknown;
  readonly status: number;
  readonly code: string;
}

describe('error responses', () => {
  const tree = routes('/', (r) => [
    r.get('/thrown', {
      handler: () => {
        throw conflict('The name is taken.', { code: 'name_taken' });
      },
    }),
    r.get('/crash', {
      handler: () => {
        throw new Error('password=hunter2');
      },
    }),
    r.get('/string', {
      handler: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- tests a thrown non-Error.
        throw 'not an error';
      },
    }),
    r.post('/items', {
      body: z.object({ name: z.string(), size: z.number() }),
      handler: ({ body }) => body,
    }),
    r.get('/limited', {
      middleware: [rateLimit({ limit: 1, window: 60_000, name: 'limited' })],
      handler: () => 'never',
    }),
    r.get('/private', {
      middleware: [authenticated()],
      handler: () => 'secret',
    }),
    r.websocket('/socket', { message: () => undefined }),
    r.get('/slow', {
      handler: ({ signal }) =>
        new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve()),
        ),
    }),
  ]);

  it.each<ProblemCase>([
    { method: 'GET', path: '/thrown', status: 409, code: 'name_taken' },
    { method: 'GET', path: '/crash', status: 500, code: 'internal_error' },
    { method: 'GET', path: '/string', status: 500, code: 'internal_error' },
    { method: 'GET', path: '/missing', status: 404, code: 'route_not_found' },
    {
      method: 'DELETE',
      path: '/thrown',
      status: 405,
      code: 'method_not_allowed',
    },
    {
      method: 'POST',
      path: '/items',
      json: { name: 1 },
      status: 400,
      code: 'validation_failed',
    },
    { method: 'GET', path: '/limited', status: 429, code: 'rate_limited' },
    {
      method: 'GET',
      path: '/private',
      status: 401,
      code: 'authentication_required',
    },
    { method: 'GET', path: '/socket', status: 426, code: 'websocket_required' },
    { method: 'GET', path: '/slow', status: 503, code: 'request_timeout' },
    { method: 'GET', path: '/docs/nope.js', status: 404, code: 'not_found' },
  ])(
    '$method $path answers problem details',
    async ({ method, path, json, status, code }) => {
      const { server } = await start(
        { routes: [tree] },
        {
          config: {
            http: {
              transport: 'none',
              requestTimeout: '50ms',
              docs: { enabled: true },
            },
          },
          providers: [provideAuth(apiKeyAuth({ keys: { ada: 'key' } }))],
        },
      );

      if (path === '/limited') {
        await server.request({ path });
      }
      const response = await server.request({ method, path, json });

      expect(response.status).toBe(status);
      expect(response.headers['content-type']).toBe('application/problem+json');
      const problem = response.json(Problem);
      expect(problem).toMatchObject({
        type: 'about:blank',
        title: expect.any(String),
        status,
        code,
        detail: expect.any(String),
        instance: path,
        requestId: response.headers['x-request-id'],
      });
      expect(response.text()).not.toContain('hunter2');
    },
  );

  it('answers invalid bodies with useful details', async () => {
    const { server } = await start({ routes: [tree] });

    const invalid = await server.request({
      method: 'POST',
      path: '/items',
      json: { name: 1 },
    });
    expect(invalid.json()).toMatchObject({
      detail: expect.stringMatching(
        /^The request is invalid: body\.name: .+ \(and 1 more\)\.$/,
      ),
      issues: [
        { in: 'body', path: 'name', message: expect.any(String) },
        { in: 'body', path: 'size', message: expect.any(String) },
      ],
    });

    const malformed = await server.request({
      method: 'POST',
      path: '/items',
      headers: { 'content-type': 'application/json' },
      body: '{"name":',
    });
    expect(malformed.json()).toMatchObject({
      status: 400,
      code: 'invalid_json',
      detail: expect.stringMatching(/^The request body is not valid JSON: /),
    });

    const text = await server.request({
      method: 'POST',
      path: '/items',
      headers: { 'content-type': 'text/plain' },
      body: 'hi',
    });
    expect(text.json()).toMatchObject({
      status: 415,
      code: 'unsupported_media_type',
      detail:
        'The request body must be JSON (content-type: application/json), not text/plain.',
    });
  });

  it('answers 400 with a code for a badly encoded path or query string', async () => {
    const { server } = await start({
      routes: [
        routes('/items', (r) => [
          r.get('/:name', {
            params: z.object({ name: z.string() }),
            handler: ({ params }) => params,
          }),
        ]),
      ],
    });

    const path = await server.request({ path: '/items/%E0%A4%A' });
    expect(path.status).toBe(400);
    expect(path.json()).toMatchObject({
      code: 'invalid_path_encoding',
      detail: 'The request path is not correctly URL-encoded.',
    });

    const query = await server.request({ path: '/items/ada?tag=%ZZ' });
    expect(query.status).toBe(400);
    expect(query.json()).toMatchObject({
      code: 'invalid_query_encoding',
      detail: 'The query string is not correctly URL-encoded.',
    });

    const decoded = await server.request({ path: '/items/%C3%A9?tag=%41' });
    expect(decoded.json()).toEqual({ name: 'é' });
  });

  it('lists the allowed methods for 405', async () => {
    const { server } = await start({ routes: [tree] });

    const response = await server.request({ method: 'PUT', path: '/thrown' });

    expect(response.headers['allow']).toBe('GET, HEAD');
    expect(response.json()).toMatchObject({
      detail: 'PUT is not allowed on /thrown; use GET, HEAD.',
    });
  });

  it('adds the trace id when tracing is on', async () => {
    const { server } = await start(
      { routes: [tree] },
      { providers: [provideTracing()] },
    );

    const response = await server.request({
      path: '/thrown',
      headers: {
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
    });

    expect(response.json()).toMatchObject({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    });
  });
});

describe('error chains', () => {
  const tree = routes('/', (r) => [
    r.post('/checkout', {
      handler: () => {
        const database = new Error('connect ECONNREFUSED 10.0.0.5:5432');
        const payments = new HttpError(503, 'The payment service is down.', {
          cause: new HttpError(502, 'The card processor did not answer.', {
            cause: database,
          }),
        });
        throw new HttpError(502, 'The order could not be placed.', {
          code: 'checkout_failed',
          cause: payments,
        });
      },
    }),
    r.get('/wrapped', {
      handler: () => {
        throw new TypeError(
          "Cannot read properties of undefined (reading 'x')",
        );
      },
    }),
    r.get('/loop', {
      handler: () => {
        const a = new HttpError(400, 'a');
        const b = new HttpError(400, 'b', { cause: a });
        Object.defineProperty(a, 'cause', { value: b });
        throw a;
      },
    }),
  ]);

  it('lists HttpError causes and hides internal ones', async () => {
    const { server, logs } = await start({ routes: [tree] });

    const response = await server.request({
      method: 'POST',
      path: '/checkout',
    });

    expect(response.status).toBe(502);
    const problem = response.json(Problem);
    expect(problem).toMatchObject({
      code: 'checkout_failed',
      detail: 'The order could not be placed.',
      causes: [
        {
          status: 503,
          code: 'service_unavailable',
          detail: 'The payment service is down.',
        },
        {
          status: 502,
          code: 'bad_gateway',
          detail: 'The card processor did not answer.',
        },
      ],
    });
    expect(response.text()).not.toContain('10.0.0.5');
    expect(
      Object.keys(response.json(z.record(z.string(), z.unknown()))).at(-1),
    ).toBe('causes');
    const logged = logs.find((record) => record.message === 'Request failed');
    expect(logged?.fields).toMatchObject({
      status: 502,
      code: 'checkout_failed',
    });
    expect(
      ((logged?.fields['err'] as Error).cause as Error).cause,
    ).toBeInstanceOf(HttpError);
  });

  it('lists internal causes with http.errors.exposeInternal', async () => {
    const { server, logs } = await start(
      { routes: [tree] },
      {
        config: {
          http: { transport: 'none', errors: { exposeInternal: true } },
        },
      },
    );

    const checkout = await server.request({
      method: 'POST',
      path: '/checkout',
    });
    expect(checkout.json(Problem).causes?.at(-1)).toEqual({
      name: 'Error',
      detail: 'connect ECONNREFUSED 10.0.0.5:5432',
    });

    const wrapped = await server.request({ path: '/wrapped' });
    expect(wrapped.json()).toMatchObject({
      status: 500,
      code: 'internal_error',
      causes: [
        {
          name: 'TypeError',
          detail: "Cannot read properties of undefined (reading 'x')",
        },
      ],
    });
    expect(
      logs.some((record) => record.message.includes('exposeInternal')),
    ).toBe(true);
  });

  it('adds the stack of the error thrown with http.errors.stack', async () => {
    const { server, logs } = await start(
      { routes: [tree] },
      { config: { http: { transport: 'none', errors: { stack: true } } } },
    );

    const response = await server.request({ path: '/wrapped' });
    const wrapped = response.json(
      Problem.extend({ stack: z.array(z.string()) }),
    );

    expect(wrapped.causes?.[0]).toMatchObject({ name: 'TypeError' });
    expect(wrapped.stack[0]).toMatch(/errors\.spec\.ts:\d+:\d+/);
    expect(Object.keys(response.json(z.object({}).loose())).slice(-2)).toEqual([
      'causes',
      'stack',
    ]);
    expect(logs.some((record) => record.message.includes('stack'))).toBe(true);
  });

  it('leaves stacks out by default', async () => {
    const { server } = await start({ routes: [tree] });

    const wrapped = (await server.request({ path: '/wrapped' })).json();

    expect(wrapped).not.toHaveProperty('stack');
  });

  it('stops at cycles', async () => {
    const { server } = await start({ routes: [tree] });

    const response = await server.request({ path: '/loop' });

    expect(response.json(Problem).causes).toEqual([
      { status: 400, code: 'bad_request', detail: 'b' },
    ]);
  });
});

describe('error mappers', () => {
  const tree = routes('/orders', (r) => [
    r.get('/:id', {
      handler: ({ params }) => inject(Orders).find(params.id),
    }),
  ]);

  it('maps domain errors thrown deep in services to HttpErrors', async () => {
    const { server } = await start(
      { routes: [tree] },
      {
        providers: [
          provideErrorMappers(
            mapError(OrderNotFound, (error) =>
              notFound(`No order ${error.id}.`, { code: 'order_not_found' }),
            ),
          ),
        ],
      },
    );

    const response = await server.request({ path: '/orders/42' });

    expect(response.status).toBe(404);
    expect(response.json()).toMatchObject({
      code: 'order_not_found',
      detail: 'No order 42.',
    });
    expect(response.text()).not.toContain('orders table');
  });

  it('answers 500 when a mapper fails, and logs both errors', async () => {
    const { server, logs } = await start(
      { routes: [tree] },
      {
        providers: [
          provideErrorMappers(() => {
            throw new Error('mapper bug');
          }),
        ],
      },
    );

    const response = await server.request({ path: '/orders/42' });

    expect(response.status).toBe(500);
    const logged = logs.find((record) => record.level === 'error');
    const cause = (logged?.fields['err'] as Error).cause as AggregateError;
    expect(cause.errors.map((error: Error) => error.message)).toEqual([
      'mapper bug',
      'order 42 is not in the orders table',
    ]);
  });
});

describe('throwing anywhere', () => {
  const FAILING = new InjectionToken<string>('FAILING');

  it.each([
    [
      'a request-scoped provider',
      routes('/', (r) => [
        r.get('/x', {
          providers: [
            provide(FAILING, {
              useFactory: () => {
                throw new Error('factory failed');
              },
            }),
          ],
          handler: () => inject(FAILING),
        }),
      ]),
      [],
    ],
    [
      'middleware before next()',
      routes('/', (r) => [
        r.get('/x', {
          middleware: [
            () => {
              throw new Error('before');
            },
          ],
          handler: () => 'ok',
        }),
      ]),
      [],
    ],
    [
      'middleware after next()',
      routes('/', (r) => [
        r.get('/x', {
          middleware: [
            async (_context, next) => {
              await next();
              throw new Error('after');
            },
          ],
          handler: () => 'ok',
        }),
      ]),
      [],
    ],
    [
      'a global plugin',
      routes('/', (r) => [r.get('/x', { handler: () => 'ok' })]),
      provideHttpMiddleware(async () => {
        await Promise.resolve();
        throw new RangeError('plugin');
      }),
    ],
    [
      'a WebSocket upgrade',
      routes('/', (r) => [
        r.websocket('/x', {
          upgrade: () => {
            throw new Error('upgrade');
          },
          message: () => undefined,
        }),
      ]),
      [],
    ],
  ] as const)('catches errors from %s', async (_where, tree, providers) => {
    const { server } = await start(
      { routes: [tree] },
      { providers: [...providers] },
    );

    const response = await server.request({
      path: '/x',
      headers: { upgrade: 'websocket' },
    });

    expect(response.status).toBe(500);
    expect(response.json()).toMatchObject({
      status: 500,
      code: 'internal_error',
      instance: '/x',
    });
  });

  it('lets outer middleware read the error behind a reply', async () => {
    const seen: (string | undefined)[] = [];
    const tree = routes('/', (r) => [
      r.get('/x', {
        middleware: [
          async (_context, next) => {
            const response = await next();
            seen.push(response.error?.code);
            return response;
          },
        ],
        handler: () => {
          throw conflict('No.', { code: 'nope' });
        },
      }),
    ]);
    const { server } = await start({ routes: [tree] });

    await server.request({ path: '/x' });

    expect(seen).toEqual(['nope']);
  });

  it('answers with a 500 when something fails outside the pipeline', async () => {
    const records: LogRecord[] = [];
    const injector = Injector.create({
      providers: [
        provideConfigValues({}),
        provide(LOG_SINK, {
          useValue: { write: (record) => records.push(record) },
        }),
      ],
    });
    const cors = {
      enabled: true,
      isPreflight: () => false,
      apply: () => {
        throw new Error('cors bug');
      },
    } as unknown as CorsPolicy;
    const engine = new HttpEngine(
      compileRoutes([routes('/', (r) => [r.get('/x', { handler: () => 1 })])]),
      {
        injector,
        logger: injector.get(Logger),
        accessLog: false,
        cors,
        requestIdHeader: 'x-request-id',
      },
    );

    const response = await dispatch(engine, { path: '/x' });

    expect(response.status).toBe(500);
    expect(response.json()).toMatchObject({
      status: 500,
      code: 'internal_error',
      instance: '/x',
      requestId: response.headers['x-request-id'],
    });
    expect(records.map((record) => record.message)).toContain(
      'Request failed outside the pipeline',
    );
  });

  it('refuses HttpErrors without an error status', () => {
    expect(() => new HttpError(302)).toThrow(
      'needs a status from 400 to 599, not 302',
    );
  });
});
