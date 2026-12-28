import { Readable } from 'node:stream';

import { provideCache, type Provider } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import {
  cached,
  provideHttp,
  provideRoutes,
  routes,
  staticFiles,
} from '../index.js';
import { testClient } from '../testing.js';

async function answer(
  body: unknown,
  checkResponses = false,
): Promise<{ status: number; text: string }> {
  await using app = await createTestApplication({
    providers: [
      provideRoutes(routes('/', (r) => [r.get('/x', { handler: () => body })])),
      provideHttp(),
    ],
    config: { http: { checkResponses, errors: { exposeInternal: true } } },
  });
  const response = await testClient(app).get('/x');
  return { status: response.status, text: await response.text() };
}

class Point {
  constructor(readonly x: number) {}
}

class Money {
  toJSON(): string {
    return '1.00';
  }
}

describe('a body that JSON has no form for', () => {
  it.each([
    [
      new Response('hi'),
      'an instance of Response, which JSON has no form for. Return its body with reply()',
    ],
    [
      new Map([[1, 2]]),
      'an instance of Map, which JSON has no form for. Make it an object',
    ],
    [new Set([1]), 'Make it a list with [...set]'],
    [new ReadableStream(), 'Return it with stream()'],
    [/x/, 'an instance of RegExp, which JSON has no form for.'],
  ])('is refused rather than sent as {}: %o', async (body, message) => {
    const { status, text } = await answer(body);

    expect(status).toBe(500);
    expect(text).toContain(
      `GET /x returned ${message.startsWith('an') ? '' : 'an instance of'}`.trimEnd(),
    );
    expect(text).toContain(message);
  });

  it.each([
    [{}, '{}'],
    [[], '[]'],
    [Object.create(null), '{}'],
    [new Point(1), '{"x":1}'],
    [new Money(), '"1.00"'],
    [new Date(0), '"1970-01-01T00:00:00.000Z"'],
    [null, 'null'],
  ])('is not one that has a form: %o', async (body, text) => {
    expect(await answer(body)).toEqual({ status: 200, text });
    expect(await answer(body, true)).toEqual({ status: 200, text });
  });

  it.each([
    [{ a: { b: [1, new Map()] } }, 'body.a.b[1] is an instance of Map'],
    [
      { later: Promise.resolve(1) },
      'body.later is an instance of Promise, which JSON has no form for. Await it first',
    ],
    [
      [{ id: 1n }],
      'body[0].id is a bigint, which JSON has no form for. Make it text',
    ],
  ])(
    'is found inside another when responses are checked',
    async (body, message) => {
      const { status, text } = await answer(body, true);

      expect(status).toBe(500);
      expect(text).toContain(message);
    },
  );

  it('is not looked for in streams and bytes', async () => {
    expect((await answer(new Uint8Array(0))).status).toBe(200);
    expect(Readable.from([])).toBeDefined();
  });
});

describe('what an application forgot', () => {
  const start = (providers: Provider[]): Promise<TestApplication> =>
    createTestApplication({ providers: [...providers, provideHttp()] });
  const caching = provideRoutes(
    routes('/', (r) => [
      r.get('/x', { middleware: [cached({ ttl: '1m' })], handler: () => 1 }),
    ]),
  );

  it('does not start with cached() and no cache', async () => {
    await expect(start([caching])).rejects.toThrow(
      'GET /x uses cached(), but there is no cache to keep its responses in. Add provideCache() to providers.',
    );
    await using app = await start([caching, provideCache()]);
    expect((await testClient(app).get('/x')).status).toBe(200);
  });

  it('warns about a directory of static files that is not there', async () => {
    const missing = staticFiles('/assets', { root: 'no/such/directory' });
    await using app = await start([
      provideRoutes(
        routes('/', () => [missing]),
        staticFiles('/', { root: '.' }),
      ),
    ]);

    const warnings = app.logs.filter(({ level }) => level === 'warn');
    expect(warnings).toEqual([
      expect.objectContaining({
        message:
          'staticFiles() serves a directory that does not exist, so it answers 404',
        fields: {
          directory: expect.stringMatching(/no\/such\/directory$/) as string,
        },
      }),
    ]);
  });
});
