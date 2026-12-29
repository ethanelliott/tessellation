import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  AsyncContext,
  createApplication,
  defineTopic,
  inject,
  InjectionToken,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  encodeEvent,
  type EventSink,
  HttpServer,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  type RouteTree,
  sse,
  stream,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';
import { compileRoutes } from './compile.js';
import type { HttpEngine } from './engine.js';
import { buildOpenApi } from './openapi.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];

const Orders = defineTopic<{ id: number }>('orders');

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

interface Started {
  app: Application;
  server: HttpServer;
  url: string;
  logs: LogRecord[];
}

async function start(
  tree: RouteTree,
  http: Record<string, unknown> = { transport: 'none' },
): Promise<Started> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', ...http },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  const server = app.injector.get(HttpServer);
  return {
    app,
    server,
    url: http['transport'] === 'none' ? '' : `http://127.0.0.1:${server.port}`,
    logs,
  };
}

function streams(server: HttpServer): number | undefined {
  return (server as unknown as { engine?: HttpEngine }).engine?.streamCount;
}

function gate(): { promise: Promise<void>; open: () => void } {
  const { promise, resolve }: PromiseWithResolvers<void> =
    Promise.withResolvers();
  return { promise, open: () => resolve() };
}

const decoder = new TextDecoder();

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: (text: string) => boolean,
): Promise<string> {
  let text = '';
  while (!done(text)) {
    const { value, done: ended } = await reader.read();
    if (ended) {
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

describe.each(TRANSPORTS)('Streaming over %s', (transport) => {
  const config = { transport };

  it('keeps what middleware set up for the request', async () => {
    const Tenant = new AsyncContext<string>('tenant');
    const Greeting = new InjectionToken<string>('Greeting', {
      factory: () => 'hello',
    });
    const say = (): string => `${inject(Greeting)} ${Tenant.require()}`;
    async function* greetings(): AsyncGenerator<{ data: string }> {
      yield { data: say() };
      await sleep(1);
      yield { data: say() };
    }
    const closed: string[] = [];
    async function* text(): AsyncGenerator<string> {
      try {
        yield say();
        await sleep(1);
        yield `, ${say()}`;
      } finally {
        closed.push(say());
      }
    }
    const { url } = await start(
      routes(
        '/',
        {
          middleware: [
            ({ request }, next) =>
              Tenant.run(request.header('x-tenant') ?? '', next),
          ],
        },
        (r) => [
          r.get('/pushed', {
            handler: () =>
              sse(async (events) => {
                events.send({ data: say() });
                await sleep(1);
                events.send({ data: say() });
                events.close();
              }),
          }),
          r.get('/pulled', { handler: () => sse(greetings()) }),
          r.get('/text', { handler: () => stream(text()) }),
        ],
      ),
      config,
    );
    const get = async (path: string, tenant: string): Promise<string> => {
      const response = await fetch(`${url}${path}`, {
        headers: { 'x-tenant': tenant },
      });
      return response.text();
    };

    const [pushed, pulled, streamed] = await Promise.all([
      get('/pushed', 'acme'),
      get('/pulled', 'globex'),
      get('/text', 'initech'),
    ]);

    expect(pushed.match(/hello acme/g)).toHaveLength(2);
    expect(pulled.match(/hello globex/g)).toHaveLength(2);
    expect(streamed).toBe('hello initech, hello initech');
    expect(closed).toEqual(['hello initech']);
  });

  it('sends each chunk as it is produced, with chunked encoding', async () => {
    const second = gate();
    const { url } = await start(
      routes('/', (r) => [
        r.get('/numbers', {
          handler: () =>
            stream(
              (async function* () {
                yield 'one\n';
                await second.promise;
                yield new TextEncoder().encode('two\n');
              })(),
              { contentType: 'text/plain', headers: { 'X-Kind': 'numbers' } },
            ),
        }),
      ]),
      config,
    );

    const response = await fetch(`${url}/numbers`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain');
    expect(response.headers.get('x-kind')).toBe('numbers');
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('transfer-encoding')).toBe('chunked');

    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(await readUntil(reader, (text) => text.includes('one'))).toBe(
      'one\n',
    );
    second.open();
    expect(await readUntil(reader, () => false)).toBe('two\n');
  });

  it('closes the connection when the source fails part-way', async () => {
    const { url, logs } = await start(
      routes('/', (r) => [
        r.get('/broken', {
          handler: () =>
            stream(
              (async function* () {
                yield 'partial';
                await sleep(20);
                throw new Error('disk on fire');
              })(),
            ),
        }),
      ]),
      config,
    );

    const response = await fetch(`${url}/broken`);
    await expect(response.text()).rejects.toThrow();
    expect(
      logs.find((record) => record.message.startsWith('The response stream'))
        ?.fields['err'],
    ).toMatchObject({ message: 'disk on fire' });
  });

  it('waits for a slow client instead of buffering', async () => {
    let produced = 0;
    const chunk = new Uint8Array(256 * 1024);
    const { url } = await start(
      routes('/', (r) => [
        r.get('/firehose', {
          handler: ({ signal }) =>
            stream(
              (async function* () {
                while (!signal.aborted && produced < 400) {
                  produced += 1;
                  yield chunk;
                }
              })(),
            ),
        }),
      ]),
      config,
    );

    const controller = new AbortController();
    const response = await fetch(`${url}/firehose`, {
      signal: controller.signal,
    });
    await sleep(300);
    expect(produced).toBeLessThan(100);
    controller.abort();
    await Promise.allSettled([response.body?.cancel()]);
  });

  it('sends a topic as events, encoding each value once', async () => {
    let encodings = 0;
    const order = (id: number): { id: number; toJSON: () => unknown } => ({
      id,
      toJSON: () => {
        encodings += 1;
        return { id };
      },
    });
    const { url, server, app } = await start(
      routes('/', (r) => [
        r.get('/orders', {
          handler: () =>
            sse((events) =>
              events.subscribe(inject(Orders), {
                event: 'order',
                filter: ({ id }) => id !== 2,
              }),
            ),
        }),
      ]),
      config,
    );
    const orders = app.injector.get(Orders);
    const controller = new AbortController();
    const readers = await Promise.all(
      [1, 2, 3].map(async () => {
        const { body } = await fetch(`${url}/orders`, {
          signal: controller.signal,
        });
        return (body as ReadableStream<Uint8Array>).getReader();
      }),
    );
    await expect.poll(() => orders.subscriberCount).toBe(3);

    for (const id of [1, 2, 3]) {
      orders.publish(order(id));
    }

    for (const reader of readers) {
      expect(await readUntil(reader, (text) => text.includes('"id":3'))).toBe(
        ':\n\nevent: order\ndata: {"id":1}\n\nevent: order\ndata: {"id":3}\n\n',
      );
    }
    expect(encodings).toBe(2);

    controller.abort();
    await expect.poll(() => orders.subscriberCount).toBe(0);
    await expect.poll(() => streams(server)).toBe(0);
  });

  it('streams server-sent events, and cleans up when the client leaves', async () => {
    let cleanedUp = false;
    let events: EventSink | undefined;
    const { url, server } = await start(
      routes('/', (r) => [
        r.get('/events', {
          handler: ({ request }) =>
            sse((sink) => {
              events = sink;
              sink.send({
                event: 'hello',
                id: '1',
                data: { resumedFrom: request.header('last-event-id') ?? null },
              });
              return () => {
                cleanedUp = true;
              };
            }),
        }),
      ]),
      config,
    );

    const controller = new AbortController();
    const response = await fetch(`${url}/events`, {
      headers: { 'last-event-id': '0' },
      signal: controller.signal,
    });
    expect(response.headers.get('content-type')).toBe(
      'text/event-stream; charset=utf-8',
    );
    expect(response.headers.get('cache-control')).toBe('no-cache');
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(
      await readUntil(reader, (text) => text.includes('"resumedFrom"')),
    ).toBe(':\n\nevent: hello\nid: 1\ndata: {"resumedFrom":"0"}\n\n');

    expect(events?.send({ data: 'line one\nline two' })).toBe(true);
    expect(await readUntil(reader, (text) => text.includes('line two'))).toBe(
      'data: line one\ndata: line two\n\n',
    );
    expect(streams(server)).toBe(1);

    controller.abort();
    await expect.poll(() => cleanedUp).toBe(true);
    await expect.poll(() => streams(server)).toBe(0);
    expect(events?.send({ data: 'too late' })).toBe(false);
  });

  it('streams a topic as server-sent events, and unsubscribes when the client leaves', async () => {
    const Rides = defineTopic<{ rider: string; watts: number }, string>(
      'rides',
      { replay: true, key: (ride) => ride.rider },
    );
    const { app, url } = await start(
      routes('/', (r) => [
        r.get('/riders/:rider/ride', {
          handler: ({ params }) =>
            sse((events) =>
              inject(Rides).subscribe((ride) => events.send({ data: ride }), {
                key: params.rider,
              }),
            ),
        }),
      ]),
      config,
    );
    const rides = app.injector.get(Rides);
    rides.publish({ rider: 'sam', watts: 180 });

    const controller = new AbortController();
    const response = await fetch(`${url}/riders/sam/ride`, {
      signal: controller.signal,
    });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(await readUntil(reader, (text) => text.includes('180'))).toBe(
      ':\n\ndata: {"rider":"sam","watts":180}\n\n',
    );
    expect(rides.subscriberCount).toBe(1);

    rides.publish({ rider: 'alex', watts: 250 });
    rides.publish({ rider: 'sam', watts: 210 });
    expect(await readUntil(reader, (text) => text.includes('210'))).toBe(
      'data: {"rider":"sam","watts":210}\n\n',
    );

    controller.abort();
    await expect.poll(() => rides.subscriberCount).toBe(0);
  });

  it.each([
    ['sse()', () => sse(() => undefined)],
    [
      'stream()',
      () =>
        stream(
          new ReadableStream<string>({
            start: (controller) => controller.enqueue(':\n\n'),
          }),
          { contentType: 'text/event-stream; charset=utf-8' },
        ),
    ],
  ])('ends events of %s when the server shuts down', async (_, handler) => {
    const { app, url } = await start(
      routes('/', (r) => [r.get('/events', { handler })]),
      config,
    );
    const response = await fetch(`${url}/events`);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await readUntil(reader, (text) => text.length > 0);

    const started = performance.now();
    await app.stop();

    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('closes the source of a stream it does not send for HEAD', async () => {
    const readable = Readable.from(['a']);
    let cancelled = false;
    const web = new ReadableStream<string>({
      cancel() {
        cancelled = true;
      },
    });
    const { url } = await start(
      routes('/', (r) => [
        r.get('/readable', { handler: () => stream(readable) }),
        r.get('/web', { handler: () => stream(web) }),
      ]),
      config,
    );

    const response = await fetch(`${url}/readable`, { method: 'HEAD' });
    await fetch(`${url}/web`, { method: 'HEAD' });

    expect(response.headers.get('content-length')).toBeNull();
    expect(readable.destroyed).toBe(true);
    expect(cancelled).toBe(true);
  });

  it.each([204, 304])('sends no content-length with a %i', async (status) => {
    const { url } = await start(
      routes('/', (r) => [
        r.get('/empty', { handler: () => reply(status, undefined) }),
      ]),
      config,
    );

    const response = await fetch(`${url}/empty`);

    expect(response.status).toBe(status);
    expect(response.headers.get('content-length')).toBeNull();
  });

  it('closes the source when the client left before the reply', async () => {
    const readable = Readable.from(['a']);
    const entered = gate();
    const leave = gate();
    const { url } = await start(
      routes('/', (r) => [
        r.get('/late', {
          handler: async () => {
            entered.open();
            await leave.promise;
            return stream(readable);
          },
        }),
      ]),
      config,
    );
    const controller = new AbortController();
    const request = Promise.allSettled([
      fetch(`${url}/late`, { signal: controller.signal }),
    ]);
    await entered.promise;
    controller.abort();
    await request;
    await sleep(100);
    leave.open();

    await expect.poll(() => readable.destroyed).toBe(true);
  });

  it('gives an aborted signal to a handler that first reads it after the client left', async () => {
    const entered = gate();
    const leave = gate();
    const seen: boolean[] = [];
    const { url } = await start(
      routes('/', (r) => [
        r.get('/late', {
          handler: async (context) => {
            entered.open();
            await leave.promise;
            seen.push(context.signal.aborted);
            return null;
          },
        }),
      ]),
      config,
    );
    const controller = new AbortController();
    const request = Promise.allSettled([
      fetch(`${url}/late`, { signal: controller.signal }),
    ]);
    await entered.promise;
    controller.abort();
    await request;
    await sleep(100);
    leave.open();

    await expect.poll(() => seen).toEqual([true]);
  });

  it('answers HEAD without opening the stream', async () => {
    let opened = false;
    const { url } = await start(
      routes('/', (r) => [
        r.get('/file', {
          handler: () =>
            stream({
              [Symbol.asyncIterator]() {
                opened = true;
                return (async function* () {
                  yield* [];
                })();
              },
            }),
        }),
      ]),
      config,
    );

    const response = await fetch(`${url}/file`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(
      'application/octet-stream',
    );
    expect(opened).toBe(false);
  });

  it('accepts multipart bodies with files', async () => {
    const { url } = await start(
      routes('/', (r) => [
        r.post('/avatars', {
          accepts: ['multipart'],
          body: z.object({
            user: z.string(),
            avatar: z.file().mime(['image/png']),
          }),
          handler: async ({ body }) => ({
            user: body.user,
            name: body.avatar.name,
            type: body.avatar.type,
            content: await body.avatar.text(),
          }),
        }),
      ]),
      config,
    );

    const form = new FormData();
    form.append('user', 'ada');
    form.append(
      'avatar',
      new File(['not really a png'], 'me.png', { type: 'image/png' }),
    );
    const response = await fetch(`${url}/avatars`, {
      method: 'POST',
      body: form,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: 'ada',
      name: 'me.png',
      type: 'image/png',
      content: 'not really a png',
    });
  });
});

describe('server-sent events', () => {
  it('encodes every field, and refuses ones that would break the stream', () => {
    expect(
      encodeEvent({
        comment: 'note',
        event: 'update',
        id: '7',
        retry: 5000,
        data: { a: 1 },
      }),
    ).toBe(': note\nevent: update\nid: 7\nretry: 5000\ndata: {"a":1}\n\n');
    expect(encodeEvent({ data: 'a\r\nb\rc' })).toBe(
      'data: a\ndata: b\ndata: c\n\n',
    );
    expect(() => encodeEvent({ event: 'a\nb' })).toThrow('line break');
    expect(() => encodeEvent({ id: 'a\0' })).toThrow('NUL');
    expect(() => encodeEvent({ retry: -1 })).toThrow(
      'Invalid server-sent event retry -1',
    );
    expect(() => encodeEvent({ retry: 1.5 })).toThrow('whole number');
    expect(() => sse([] as never, { heartbeat: -5 })).toThrow('heartbeat');
  });

  it('sends keep-alive comments while waiting for events', async () => {
    const { server } = await start(
      routes('/', (r) => [
        r.get('/slow', {
          handler: () =>
            sse(
              (async function* () {
                await sleep(80);
                yield { data: 'finally' };
              })(),
              { heartbeat: 20, retry: 3000 },
            ),
        }),
      ]),
    );

    const response = await server.request({ path: '/slow' });
    const text = response.text();
    expect(text.startsWith('retry: 3000\n\n')).toBe(true);
    expect(text.match(/^:\n\n/gm)?.length).toBeGreaterThanOrEqual(2);
    expect(text.endsWith('data: finally\n\n')).toBe(true);
    expect(response.incomplete).toBe(false);
  });

  it('runs the push function in the injection context', async () => {
    const GREETING = new InjectionToken<string>('GREETING', {
      factory: () => 'hi',
    });
    const { server } = await start(
      routes('/', (r) => [
        r.get('/greet', {
          handler: () =>
            sse((events) => {
              events.send({ data: inject(GREETING) });
              events.close();
            }),
        }),
      ]),
    );

    const response = await server.request({ path: '/greet' });
    expect(response.text()).toBe(':\n\ndata: hi\n\n');
  });

  it('closes the stream when a client falls too far behind', async () => {
    const { server, logs } = await start(
      routes('/', (r) => [
        r.get('/flood', {
          handler: () =>
            sse(
              (events) => {
                for (let index = 0; index < 5; index += 1) {
                  events.send({ data: index });
                }
              },
              { maxQueue: 3 },
            ),
        }),
      ]),
    );

    const response = await server.request({ path: '/flood' });
    expect(response.incomplete).toBe(true);
    expect(
      logs.find((record) => record.message.startsWith('The response stream'))
        ?.fields['err'],
    ).toMatchObject({ message: expect.stringContaining('3 events behind') });
  });

  it('closes the connection when a stream produces something that is not text or bytes', async () => {
    const { server, logs } = await start(
      routes('/', (r) => [
        r.get('/odd', {
          handler: () =>
            stream(
              (async function* () {
                yield 'fine';
                yield 42 as unknown as string;
              })(),
            ),
        }),
      ]),
    );

    const response = await server.request({ path: '/odd' });
    expect(response.incomplete).toBe(true);
    expect(response.text()).toBe('fine');
    expect(
      logs.find((record) => record.message.startsWith('The response stream'))
        ?.fields['err'],
    ).toMatchObject({ message: expect.stringContaining('a number') });
  });
});

describe('form bodies', () => {
  const tree = routes('/', (r) => [
    r.post('/search', {
      accepts: ['form', 'json'],
      body: z.object({ q: z.string(), tag: z.array(z.string()).optional() }),
      handler: ({ body }) => body,
    }),
    r.post('/json-only', {
      body: z.object({ q: z.string() }),
      handler: ({ body }) => body,
    }),
    r.post('/upload', {
      accepts: ['multipart'],
      body: z.object({ file: z.file() }),
      handler: ({ body }) => ({ size: body.file.size }),
    }),
  ]);

  it('parses URL-encoded forms, with repeated fields as arrays', async () => {
    const { server } = await start(tree);

    const form = await server.request({
      method: 'POST',
      path: '/search',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'q=red+shoes&tag=a&tag=b%20c',
    });
    expect(form.status).toBe(200);
    expect(form.json()).toEqual({ q: 'red shoes', tag: ['a', 'b c'] });

    const json = await server.request({
      method: 'POST',
      path: '/search',
      json: { q: 'boots' },
    });
    expect(json.json()).toEqual({ q: 'boots' });
  });

  it('answers 415 with the formats the route accepts', async () => {
    const { server } = await start(tree);

    const form = await server.request({
      method: 'POST',
      path: '/json-only',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'q=x',
    });
    expect(form.status).toBe(415);
    expect(form.json()).toMatchObject({
      code: 'unsupported_media_type',
      detail:
        'The request body must be JSON (content-type: application/json), not application/x-www-form-urlencoded.',
    });

    const json = await server.request({
      method: 'POST',
      path: '/upload',
      json: { file: 'x' },
    });
    expect(json.status).toBe(415);
    expect(json.json()).toMatchObject({
      detail: expect.stringContaining('multipart form data'),
    });
  });

  it('answers 400 for a malformed multipart body', async () => {
    const { server } = await start(tree);

    const response = await server.request({
      method: 'POST',
      path: '/upload',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: 'not multipart at all',
    });
    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_form' });
  });

  it('validates files like any other field', async () => {
    const { server } = await start(tree);

    const body = new Response(
      (() => {
        const form = new FormData();
        form.append('file', 'just text');
        return form;
      })(),
    );
    const response = await server.request({
      method: 'POST',
      path: '/upload',
      headers: {
        'content-type': body.headers.get('content-type') as string,
      },
      body: new Uint8Array(await body.arrayBuffer()),
    });
    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'validation_failed',
      issues: [expect.objectContaining({ in: 'body', path: 'file' })],
    });
  });

  it('checks accepts when compiling routes, and documents each format', () => {
    expect(() =>
      compileRoutes([
        routes('/', (r) => [
          r.post('/x', { accepts: ['form'], handler: () => undefined }),
        ]),
      ]),
    ).toThrow('sets accepts but has no body schema');
    expect(() =>
      compileRoutes([
        routes('/', (r) => [
          r.post('/x', {
            accepts: ['xml' as 'json'],
            body: z.object({}),
            handler: () => undefined,
          }),
        ]),
      ]),
    ).toThrow('unknown body format "xml"');

    const doc = buildOpenApi(compileRoutes([tree]), {
      title: 'Test',
      version: '1',
    });
    const content = (method: string, path: string): Record<string, unknown> =>
      (
        (doc.paths[path] as Record<string, Record<string, unknown>>)[method][
          'requestBody'
        ] as { content: Record<string, unknown> }
      ).content;
    expect(Object.keys(content('post', '/search'))).toEqual([
      'application/x-www-form-urlencoded',
      'application/json',
    ]);
    expect(content('post', '/upload')).toEqual({
      'multipart/form-data': {
        schema: expect.objectContaining({
          properties: {
            file: expect.objectContaining({ format: 'binary' }),
          },
        }),
      },
    });
  });
});
