import { inject, LOG_SINK, provide } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  created,
  type HttpRequest,
  HttpServer,
  noContent,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  sse,
  stream,
} from '../index.js';
import { readJson, type TestBody, testClient } from '../testing.js';

const tree = routes('/notes', (r) => [
  r.get('/', {
    handler: ({ request }) => ({
      page: request.queryString,
      user: principal().id,
    }),
  }),
  r.post('/', {
    body: z.object({ text: z.string() }),
    handler: ({ body }) =>
      created({ text: body.text }, '/notes/1').cookie('last', body.text),
  }),
  r.delete('/:id', { handler: () => noContent() }),
]);

async function start(
  config?: Record<string, unknown>,
): Promise<TestApplication> {
  return createTestApplication({
    providers: [
      provideRoutes(tree),
      provideHttp({ port: 3000 }),
      provideAuth(apiKeyAuth({ keys: { ada: 'ada-key', grace: 'grace-key' } })),
    ],
    config,
  });
}

class Ticks {
  readonly next = Promise.withResolvers<undefined>();
  readonly ended = vi.fn<() => void>();
  isWaiting = false;
  produced = 0;
}

async function* endless(ticks: Ticks): AsyncGenerator<Uint8Array> {
  for (;;) {
    ticks.produced += 1;
    yield await Promise.resolve(new Uint8Array(64 * 1024));
  }
}

async function* failing(): AsyncGenerator<string> {
  yield await Promise.resolve('some');
  throw new Error('broken');
}

async function startTicking(): Promise<TestApplication> {
  const ticking = routes('/', (r) => [
    r.get('/ticks', {
      handler: () => {
        const { ended, next } = inject(Ticks);
        return sse((events) => {
          events.signal.addEventListener('abort', ended);
          events.send({ data: 1 });
          void next.promise.then(() => events.send({ data: 2 }));
        });
      },
    }),
    r.get('/never', {
      handler: async ({ signal }) => {
        const ticks = inject(Ticks);
        signal.addEventListener('abort', ticks.ended);
        ticks.isWaiting = true;
        return new Promise(() => undefined);
      },
    }),
    r.get('/endless', {
      handler: () => {
        const ticks = inject(Ticks);
        return stream(endless(ticks));
      },
    }),
    r.get('/failing', { handler: () => stream(failing()) }),
  ]);
  return createTestApplication({
    providers: [
      Ticks,
      provide(LOG_SINK, { useValue: { write: () => undefined } }),
      provideRoutes(ticking),
      provideHttp(),
    ],
    config: { http: { drainTimeout: 50 } },
  });
}

function readerOf(response: Response): {
  until: (expected: string) => Promise<void>;
  cancel: () => Promise<void>;
} {
  const reader = response.body
    ?.pipeThrough(new TextDecoderStream())
    .getReader();
  return {
    until: async (expected) => {
      let text = '';
      while (!text.includes(expected)) {
        const read = await reader?.read();
        if (read?.value === undefined) {
          throw new Error(`The body ended without ${expected}.`);
        }
        text += read.value;
      }
    },
    cancel: async () => reader?.cancel(),
  };
}

describe('testClient', () => {
  it('answers with standard responses, sending default headers', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const response = await client.post('/notes', { text: 'hi' });

    expect(response.status).toBe(201);
    expect(response.headers.get('location')).toBe('/notes/1');
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^last=hi;/),
    ]);
    expect(await response.json()).toEqual({ text: 'hi' });
  });

  it('switches headers per client and per request', async () => {
    await using app = await start();
    const anonymous = testClient(app);
    const grace = anonymous.withHeaders({ 'x-api-key': 'grace-key' });

    expect((await anonymous.get('/notes')).status).toBe(401);
    expect(await (await grace.get('/notes?page=2')).json()).toEqual({
      page: 'page=2',
      user: 'grace',
    });
    const asAda = await grace.get('/notes', {
      headers: { 'x-api-key': 'ada-key' },
    });
    expect(await asAda.json()).toMatchObject({ user: 'ada' });
  });

  it('sends problem details and empty bodies as they are', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const invalid = await client.post('/notes', { text: 1 });
    const deleted = await client.delete('/notes/1');

    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('content-type')).toBe(
      'application/problem+json',
    );
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
  });

  it('appends query parameters to the path', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const response = await client.get('/notes?sort=asc', {
      query: { page: 2, tag: ['a', 'b c'], draft: false, skip: undefined },
    });

    expect(await response.json()).toMatchObject({
      page: 'sort=asc&page=2&tag=a&tag=b+c&draft=false',
    });
  });

  it('sends a string as JSON, and a raw body as it is', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const asJson = await client.post('/notes', 'hi');
    const raw = await client.post('/notes', undefined, {
      body: '{"text":"raw"}',
      headers: { 'content-type': 'application/json' },
    });

    expect(asJson.status).toBe(400);
    expect(await readJson(raw, z.object({ text: z.string() }))).toEqual({
      text: 'raw',
    });
  });

  it('rejects a body that does not match the schema', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    await expect(
      readJson(
        client.post('/notes', { text: 'hi' }),
        z.object({ id: z.number() }),
      ),
    ).rejects.toThrow('The response body does not match the schema: id: ');
  });

  it('checks the JSON of a dispatched request against a schema', async () => {
    await using app = await start();
    const server = app.get(HttpServer);
    const headers = { 'x-api-key': 'ada-key' };

    const response = await server.request({
      method: 'POST',
      path: '/notes',
      headers,
      json: { text: 'hi' },
    });

    expect(response.json(z.object({ text: z.string() })).text).toBe('hi');
    expect(() => response.json(z.object({ text: z.number() }))).toThrow(
      'text: ',
    );
    await expect(
      server.request({ path: '/notes', headers, body: 'a', json: 'b' }),
    ).rejects.toThrow('A test request takes `body` or `json`, not both.');
  });

  it('reads a stream that stays open as it comes', async () => {
    await using app = await startTicking();
    const { ended } = app.get(Ticks);

    const response = await testClient(app).get('/ticks');
    const events = readerOf(response);

    expect(response.status).toBe(200);
    await events.until('data: 1');
    app.get(Ticks).next.resolve(undefined);
    await events.until('data: 2');
    expect(ended).not.toHaveBeenCalled();

    await events.cancel();
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  });

  it('ends a stream when its signal is aborted, like a client that leaves', async () => {
    await using app = await startTicking();
    const { ended } = app.get(Ticks);
    const controller = new AbortController();
    const reason = new Error('left');

    const response = await testClient(app).get('/ticks', {
      signal: controller.signal,
    });
    const events = readerOf(response);
    await events.until('data: 1');
    controller.abort(reason);

    await expect(events.until('data: 2')).rejects.toBe(reason);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  });

  it('aborts a request that has not answered yet', async () => {
    await using app = await startTicking();
    const { ended } = app.get(Ticks);
    const controller = new AbortController();
    const reason = new Error('left');

    const pending = testClient(app).get('/never', {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(app.get(Ticks).isWaiting).toBe(true));
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(ended).toHaveBeenCalledOnce();
    await expect(
      testClient(app).get('/never', { signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it('waits for the reader of a stream without an end', async () => {
    await using app = await startTicking();

    const response = await testClient(app).get('/endless');
    const chunks = readerOf(response);
    await chunks.until('\0');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { produced } = app.get(Ticks);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(produced).toBeLessThan(40);
    expect(app.get(Ticks).produced).toBe(produced);
    await chunks.until('\0');
    await vi.waitFor(() =>
      expect(app.get(Ticks).produced).toBeGreaterThan(produced),
    );
    await chunks.cancel();
  });

  it('fails to read a stream that fails part-way', async () => {
    await using app = await startTicking();

    const response = await testClient(app).get('/failing');

    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow(
      'The response ended before it was complete.',
    );
  });

  it('sends forms as fetch() does', async () => {
    const handler = ({
      body,
      request,
    }: {
      body: Record<string, unknown>;
      request: HttpRequest;
    }): unknown => ({
      type: request.headers['content-type']?.replace(/boundary=.+/, ''),
      fields: Object.entries(body).map(([name, value]) =>
        value instanceof File ? [name, value.name, value.size] : [name, value],
      ),
    });
    const body = z.record(z.string(), z.unknown());
    const forms = routes('/', (r) => [
      r.post('/token', { accepts: ['form'], body, handler }),
      r.post('/avatar', { accepts: ['multipart'], body, handler }),
    ]);
    await using app = await createTestApplication({
      providers: [provideRoutes(forms), provideHttp()],
    });
    const client = testClient(app);
    const avatar = new FormData();
    avatar.append('user', 'ada');
    avatar.append('image', new File(['png'], 'me.png'));
    const send = async (path: string, form: TestBody): Promise<unknown> =>
      (await client.fetch(path, { method: 'POST', body: form })).json();

    expect(
      await send('/token', new URLSearchParams({ code: 'a b&c' })),
    ).toEqual({
      type: 'application/x-www-form-urlencoded;charset=UTF-8',
      fields: [['code', 'a b&c']],
    });
    expect(await send('/avatar', avatar)).toEqual({
      type: 'multipart/form-data; ',
      fields: [
        ['user', 'ada'],
        ['image', 'me.png', 3],
      ],
    });
    await expect(
      client.post('/token', new URLSearchParams({ code: 'a' })),
    ).rejects.toThrow('takes a form as `body`, not `json`');
  });

  it('serves in memory by default in a test application', async () => {
    await using app = await start();

    expect(app.get(HttpServer).transport).toBe('none');
    expect(app.get(HttpServer).port).toBeUndefined();
  });

  it('serves over a socket when config sets a transport', async () => {
    await using app = await start({
      http: { transport: 'node', port: 0, host: '127.0.0.1' },
    });

    expect(app.get(HttpServer).transport).toBe('node');
    expect(app.get(HttpServer).port).toBeGreaterThan(0);
  });
});
