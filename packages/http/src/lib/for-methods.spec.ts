import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import {
  forMethods,
  type Middleware,
  provideHttp,
  provideRoutes,
  routes,
  unauthorized,
  WRITE_METHODS,
} from '../index.js';
import { testClient } from '../testing.js';
import { compileRoutes } from './compile.js';
import { documentErrors } from './documented-errors.js';
import { buildOpenApi } from './openapi.js';

const requireKey = documentErrors(
  (context, next) => {
    if (context.request.header('x-key') !== 'secret') {
      throw unauthorized();
    }
    return next();
  },
  { 401: 'Missing key.' },
);

const tree = routes(
  '/notes',
  { middleware: [forMethods(WRITE_METHODS, requireKey)] },
  (r) => [
    r.get('/', { handler: () => 'list' }),
    r.post('/', { handler: () => 'created' }),
    r.delete('/', { handler: () => 'deleted' }),
  ],
);

describe('forMethods', () => {
  it('runs middleware only for the methods given', async () => {
    await using app = await createTestApplication({
      providers: [provideRoutes(tree), provideHttp()],
      config: { http: { transport: 'none' } },
    });
    const client = testClient(app);

    expect((await client.get('/notes')).status).toBe(200);
    expect((await client.post('/notes', { json: {} })).status).toBe(401);
    expect((await client.delete('/notes')).status).toBe(401);
    expect(
      (await client.delete('/notes', { headers: { 'x-key': 'secret' } }))
        .status,
    ).toBe(200);
  });

  it('documents the middleware only on the routes it applies to', () => {
    const document = buildOpenApi(compileRoutes([tree]), {
      title: 'Notes',
      version: '1',
    });
    const notes = document.paths['/notes'] as Record<
      string,
      { responses: Record<string, unknown> }
    >;

    expect(notes['get'].responses).not.toHaveProperty('401');
    expect(notes['post'].responses).toHaveProperty('401');
  });

  it('keeps only the methods both calls allow when nested', async () => {
    const seen: string[] = [];
    const mark: Middleware = (context, next) => {
      seen.push(context.request.method);
      return next();
    };
    const nested = routes(
      '/',
      {
        middleware: [
          forMethods(['GET', 'POST'], forMethods(['POST', 'PUT'], mark)),
        ],
      },
      (r) => [
        r.get('/', { handler: () => null }),
        r.post('/', { handler: () => null }),
        r.put('/', { handler: () => null }),
      ],
    );
    await using app = await createTestApplication({
      providers: [provideRoutes(nested), provideHttp()],
      config: { http: { transport: 'none' } },
    });
    const client = testClient(app);

    await client.get('/');
    await client.post('/', { json: {} });
    await client.put('/', { json: {} });

    expect(seen).toEqual(['POST']);
  });
});
