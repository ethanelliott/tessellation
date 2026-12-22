import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { createClient, HttpClientError } from '../client.js';
import {
  created,
  noContent,
  provideHttp,
  provideRoutes,
  routes,
  upload,
} from '../index.js';
import { testFetch } from '../testing.js';

const Note = z.object({ id: z.string(), text: z.string(), at: z.date() });

const noteRoutes = routes('/notes', (r) => [
  r.get('/', {
    query: z.object({ tag: z.array(z.string()).optional() }),
    response: z.array(Note),
    handler: ({ query }) =>
      (query.tag ?? []).map((tag) => ({ id: tag, text: tag, at: new Date(0) })),
  }),
  r.post('/', {
    body: z.object({ text: z.string() }),
    response: { 201: Note, 409: z.object({ reason: z.string() }) },
    handler: ({ body }) =>
      created({ id: '1', text: body.text, at: new Date(0) }, '/notes/1'),
  }),
  r.group('/:noteId', (r) => [
    r.get('/', {
      response: Note,
      handler: ({ params }) => ({
        id: params.noteId,
        text: 'hi',
        at: new Date(0),
      }),
    }),
    r.delete('/', { handler: () => noContent() }),
    r.put('/file', {
      body: upload(),
      handler: async ({ body }) => ({ size: (await body.bytes()).length }),
    }),
  ]),
]);

const files = routes('/files', (r) => [
  r.get('/*path', { handler: ({ params }) => params.path }),
]);

type Api = typeof noteRoutes | typeof files;

let app: TestApplication | undefined;

afterEach(async () => {
  await app?.stop();
});

async function client(): Promise<ReturnType<typeof createClient<Api>>> {
  app = await createTestApplication({
    providers: [
      provideRoutes(noteRoutes, files),
      provideHttp({ prefix: '/api' }),
    ],
  });
  return createClient<Api>('http://test/api/', { fetch: testFetch(app) });
}

describe('createClient', () => {
  it('fills params, encodes query and body, and decodes JSON', async () => {
    const api = await client();

    const note = await api.get('/notes/:noteId', { params: { noteId: 'a b' } });
    const list = await api.get('/notes', { query: { tag: ['x', 'y'] } });
    const made = await api.post('/notes', { body: { text: 'new' } });

    expect(note).toEqual({ id: 'a b', text: 'hi', at: new Date(0).toJSON() });
    expect(list.map(({ id }) => id)).toEqual(['x', 'y']);
    expect(made.text).toBe('new');
    expectTypeOf(note.at).toEqualTypeOf<string>();
    expectTypeOf(made).toEqualTypeOf<{
      id: string;
      text: string;
      at: string;
    }>();
  });

  it('resolves replies without a body to undefined', async () => {
    const api = await client();

    const result = await api.delete('/notes/:noteId', {
      params: { noteId: '1' },
    });

    expect(result).toBeUndefined();
  });

  it('throws an HttpClientError with the problem details outside 2xx', async () => {
    const api = await client();

    const error = await api
      .post('/notes', { body: { text: 1 } as never })
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(HttpClientError);
    expect(error).toMatchObject({
      status: 400,
      body: { code: 'validation_failed' },
    });
  });

  it('sends form data and blobs as they are', async () => {
    const api = await client();

    const result = await api.put('/notes/:noteId/file', {
      params: { noteId: '1' },
      body: new Blob(['hello'], { type: 'text/plain' }),
    });

    expect(result).toEqual({ size: 5 });
  });

  it('keeps the slashes of wildcard params', async () => {
    const api = await client();

    expect(await api.get('/files/*path', { params: { path: 'a/b c' } })).toBe(
      'a/b c',
    );
  });

  it.each(['', '.', '..'])(
    'refuses %j as a path param, which would address another route',
    async (noteId) => {
      const api = await client();

      await expect(
        api.get('/notes/:noteId', { params: { noteId } }),
      ).rejects.toThrow('The "noteId" parameter of /notes/:noteId cannot be');
    },
  );

  it('refuses dot segments in wildcard params', async () => {
    const api = await client();

    await expect(
      api.get('/files/*path', { params: { path: 'a/../../notes/1' } }),
    ).rejects.toThrow('would address another path');
    expect(await api.get('/files/*path', { params: { path: 'a/..b' } })).toBe(
      'a/..b',
    );
  });

  it("sends the client headers, then each call's", async () => {
    const seen: Headers[] = [];
    const api = createClient<Api>('http://test', {
      headers: async () => ({ authorization: 'Bearer t', 'x-a': '1' }),
      fetch: async (request) => {
        seen.push(request.headers);
        return new Response(null, { status: 204 });
      },
    });

    await api.delete('/notes/:noteId', {
      params: { noteId: '1' },
      headers: { 'x-a': '2' },
    });

    expect(Object.fromEntries(seen[0] ?? [])).toEqual({
      authorization: 'Bearer t',
      'x-a': '2',
    });
  });

  it('types paths, params and bodies from the routes', async () => {
    const api = await client();

    expectTypeOf(api.get)
      .parameter(0)
      .toEqualTypeOf<'/notes' | '/notes/:noteId' | '/files/*path'>();
    const misuse = (): void => {
      // @ts-expect-error -- the path has a noteId parameter.
      void api.get('/notes/:noteId');
      // @ts-expect-error -- the body is checked against the route's schema.
      void api.post('/notes', { body: { text: 1 } });
      // @ts-expect-error -- no route answers POST /files.
      void api.post('/files');
    };
    expectTypeOf(misuse).toBeFunction();
    await expect(api.get('/notes/:noteId', {} as never)).rejects.toThrow(
      'needs the "noteId" parameter',
    );
  });
});
