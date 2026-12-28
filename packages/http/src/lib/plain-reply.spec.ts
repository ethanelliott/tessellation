import { onStart } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  conflict,
  mapError,
  noContent,
  provideErrorMappers,
  provideHttp,
  provideRoutes,
  routes,
  type RouteTree,
} from '../index.js';
import { testClient } from '../testing.js';

const Note = z.object({ id: z.number() });
const found = (id?: number): never => (id === undefined ? id : { id }) as never;

async function start(tree: RouteTree): Promise<TestApplication> {
  return createTestApplication({
    providers: [provideRoutes(tree), provideHttp()],
    config: { http: { errors: { exposeInternal: true } } },
  });
}

describe('a value that a handler returns', () => {
  it('gets the only 2xx status the route declares', async () => {
    await using app = await start(
      routes('/', (r) => [
        r.post('/notes', {
          response: { 201: Note, 409: z.object({}) },
          handler: () => ({ id: 1, secret: true }),
        }),
        r.post('/later', {
          response: { 202: Note },
          handler: async () => Promise.resolve({ id: 2 }),
        }),
        r.get('/both', {
          response: { 200: Note, 201: Note },
          handler: () => ({ id: 3 }),
        }),
        r.get('/none', { handler: () => ({ id: 4 }) }),
      ]),
    );
    const client = testClient(app);

    const created = await client.post('/notes');
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: 1 });
    expect((await client.post('/later')).status).toBe(202);
    expect((await client.get('/both')).status).toBe(200);
    expect((await client.get('/none')).status).toBe(200);
  });

  it('is refused when it could have several statuses', async () => {
    await using app = await start(
      routes('/', (r) => [
        r.post('/notes', {
          response: { 201: Note, 202: Note },
          handler: () => found(1),
        }),
      ]),
    );

    const response = await testClient(app).post('/notes');

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      causes: [
        {
          detail:
            'POST /notes declares the responses 201 and 202, so its handler has to say which it sends: return reply(201, body).',
        },
      ],
    });
  });

  it('cannot be undefined when the route declares a body', async () => {
    await using app = await start(
      routes('/', (r) => [
        r.get('/now', { response: Note, handler: () => found() }),
        r.get('/later', {
          response: Note,
          handler: async () => Promise.resolve(found()),
        }),
        r.get('/explicit', { response: Note, handler: () => noContent() }),
        r.delete('/undeclared', { handler: () => undefined }),
      ]),
    );
    const client = testClient(app);

    for (const path of ['/now', '/later']) {
      const response = await client.get(path);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        causes: [
          {
            detail: `GET ${path} declares a 200 response, but its handler returned undefined. Throw notFound() when there is nothing to send, or return noContent().`,
          },
        ],
      });
    }
    expect((await client.get('/explicit')).status).toBe(204);
    expect((await client.delete('/undeclared')).status).toBe(204);
  });
});

const HTTP_PROBLEM: unique symbol = Symbol.for('tessellation.http-problem');

class RowMissing extends Error {
  readonly [HTTP_PROBLEM] = {
    status: 404,
    code: 'row_missing',
    detail: 'No such note.',
  };
}

describe('an error that says how to answer it', () => {
  const tree = routes('/', (r) => [
    r.get('/note', {
      handler: () => {
        throw new RowMissing('No notes row matches.');
      },
    }),
  ]);

  it('is answered like that without a mapper', async () => {
    await using app = await start(tree);

    const response = await testClient(app).get('/note');

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'row_missing',
      detail: 'No such note.',
    });
    expect(app.logs.filter(({ level }) => level === 'error')).toEqual([]);
  });

  it('leaves the last word to a mapper of the application', async () => {
    await using app = await createTestApplication({
      providers: [
        provideErrorMappers(mapError(RowMissing, () => conflict('Gone.'))),
        provideRoutes(tree),
        provideHttp(),
      ],
    });

    expect((await testClient(app).get('/note')).status).toBe(409);
  });
});

describe('routes without provideHttp()', () => {
  it('are warned about once', async () => {
    const tree = routes('/', (r) => [r.get('/', { handler: () => 'hi' })]);
    await using app = await createTestApplication({
      providers: [
        provideRoutes(tree),
        provideRoutes(tree),
        onStart(() => undefined),
      ],
    });

    expect(
      app.logs
        .filter(({ level }) => level === 'warn')
        .map((log) => log.message),
    ).toEqual([
      'Routes are provided but not served: add provideHttp() to providers.',
    ]);
  });
});
