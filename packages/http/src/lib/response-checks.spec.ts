import { Readable } from 'node:stream';

import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  html,
  provideHttp,
  provideRoutes,
  reply,
  type ResponseSchemas,
  routes,
  stream,
} from '../index.js';
import { testClient } from '../testing.js';

const Author = z.object({ name: z.string() }).meta({ id: 'Author' });
const Note = z.object({
  id: z.int(),
  status: z.enum(['open', 'done']).optional(),
  at: z.date().optional(),
  authors: z.array(Author).optional(),
  size: z.union([z.string(), z.number()]).optional(),
  place: z.union([Author, z.object({ x: z.number() })]).optional(),
});

async function answer(
  body: unknown,
  response: ResponseSchemas = Note,
  config: object = {},
): Promise<{ status: number; body: unknown; detail: string | undefined }> {
  await using app = await createTestApplication({
    providers: [
      provideRoutes(
        routes('/', (r) => [
          r.get('/x', { response, handler: () => body as never }),
        ]),
      ),
      provideHttp(),
    ],
    config: { http: { errors: { exposeInternal: true }, ...config } },
  });
  const answered = await testClient(app).get('/x');
  const text = await answered.text();
  const parsed: unknown = text.startsWith('{') ? JSON.parse(text) : text;
  const [, detail] = /doesn't describe: (.*?)\."/.exec(text) ?? [];
  return { status: answered.status, body: parsed, detail };
}

describe('http.checkResponses', () => {
  it.each([
    [{}, 'id is missing'],
    [{ id: 'x' }, 'id is a string, not of type integer'],
    [
      { id: 1, authors: [{ name: 'Ada' }, { nme: 'Bo' }] },
      'authors[1].name is missing',
    ],
    [
      { id: 1, authors: {} },
      'authors is an instance of Object, not of type array',
    ],
    [{ id: 1, size: [] }, 'size is a list, not of type string or number'],
    [
      { id: 1, place: {} },
      'place is an instance of Object, not any of the shapes it may have',
    ],
    ['text', 'it is a string, not of type object'],
    [null, 'it is null, not of type object'],
  ])('refuses %j, and says why', async (body, detail) => {
    expect(await answer(body)).toMatchObject({ status: 500, detail });
  });

  it('names the values that are allowed', async () => {
    const { body } = await answer({ id: 1, status: 'lost' });

    expect(JSON.stringify(body)).toContain('not one of');
    expect(JSON.stringify(body)).toContain('open');
  });

  it('lets through what the schema describes, and fields it leaves out', async () => {
    const at = new Date(0);
    const note = { id: 1, at, size: 2, authors: [{ name: 'Ada' }] };

    expect(await answer({ ...note, secret: 'x' })).toMatchObject({
      status: 200,
      body: { ...note, at: at.toISOString() },
    });
    expect(await answer(html`<p>hi</p>`)).toMatchObject({ status: 200 });
    expect(await answer(stream(Readable.from(['a'])))).toMatchObject({
      status: 200,
    });
  });

  it('checks each status by its own schema, and only those declared', async () => {
    const schemas = { 200: Note, 409: Author };

    expect(await answer(reply(409, { id: 1 }), schemas)).toMatchObject({
      status: 500,
      detail: 'name is missing',
    });
    expect(await answer(reply(418, { id: 'x' }), schemas)).toMatchObject({
      status: 418,
    });
  });

  it('can be turned off', async () => {
    expect(await answer({}, Note, { checkResponses: false })).toMatchObject({
      status: 200,
      body: {},
    });
  });
});
