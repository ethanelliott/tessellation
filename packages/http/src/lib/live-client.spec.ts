import {
  type Application,
  createApplication,
  defineTopic,
  inject,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import {
  type Client,
  type ClientOptions,
  type ClientSocket,
  createClient,
  HttpClientError,
  type SocketClosed,
} from '../client.js';
import {
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
  type TypedEventSink,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';
import type { EndpointsOf } from './client-types.js';
import { compileRoutes } from './compile.js';
import { buildOpenApi } from './openapi.js';

const TRANSPORTS = await testTransports();
const FAST = { delay: 5, maxDelay: 20 };

const Order = z.object({ id: z.number(), at: z.date() });
type OrderEvents = TypedEventSink<{ order: typeof Order; note: z.ZodString }>;

const Orders = defineTopic<{ id: number; at: Date; secret: string }, number>(
  'orders',
  { key: (order) => order.id },
);

const Said = z.object({ text: z.string().max(10) });

let streams: { sink: OrderEvents; seen: string | undefined }[] = [];
let sockets: { close: (code: number, reason: string) => void }[] = [];
let ended = 0;

const live = routes('/live', (r) => [
  r.events('/orders/:shop', {
    params: z.object({ shop: z.coerce.number() }),
    query: z.object({ all: z.stringbool().optional() }),
    events: { order: Order, note: z.string() },
    open: (sink, { params, request }) => {
      streams.push({ sink, seen: request.headers['last-event-id'] });
      const stop = sink.subscribe(inject(Orders), {
        event: 'order',
        key: params.shop,
      });
      return () => {
        ended += 1;
        stop();
      };
    },
  }),
  r.websocket('/rooms/:room', {
    query: z.object({ as: z.string() }),
    receives: Said,
    sends: z.object({ from: z.string(), text: z.string() }),
    upgrade: ({ params, query }) => `${query.as}@${params.room}`,
    open: (socket) => {
      sockets.push(socket);
    },
    message: (socket, { text }) => {
      expectTypeOf(text).toEqualTypeOf<string>();
      const message = { from: socket.data, text, secret: 'x' };
      socket.send(message);
    },
  }),
  r.websocket('/lenient', {
    receives: z.string().refine(async (text) => Promise.resolve(text !== 'no')),
    sends: z.string(),
    message: (socket, text) => socket.send(text),
    invalid: (socket, problem) => socket.send(problem),
  }),
  r.websocket('/raw', { message: (socket, text) => socket.send(text) }),
]);

const apps: Application[] = [];
const clients: { close: () => void }[] = [];

afterEach(async () => {
  for (const socket of clients.splice(0)) {
    socket.close();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  streams = [];
  sockets = [];
  ended = 0;
});

describe.each(TRANSPORTS)('a live client over %s', (transport) => {
  async function client(
    options?: ClientOptions,
  ): Promise<ReturnType<typeof createClient<typeof live>>> {
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { transport, port: 0, host: '127.0.0.1' },
        }),
        provideRoutes(live),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const { port } = app.get(HttpServer);
    return createClient<typeof live>(`http://127.0.0.1:${port}`, options);
  }

  async function streaming(count = 1): Promise<OrderEvents> {
    await vi.waitFor(() => expect(streams).toHaveLength(count));
    return streams[count - 1].sink;
  }

  async function connected(count = 1): Promise<(typeof sockets)[number]> {
    await vi.waitFor(() => expect(sockets).toHaveLength(count));
    return sockets[count - 1];
  }

  it('reads typed events with only their declared data', async () => {
    const api = await client();
    const events = api.events('/live/orders/:shop', { params: { shop: 7 } });
    const first = events.next();
    const sink = await streaming();
    const secret = { id: 7, at: new Date(0), secret: 'x' };
    apps[0].get(Orders).publish({ ...secret, id: 8 });
    apps[0].get(Orders).publish(secret);
    sink.send({ event: 'note', data: '42\nand more', id: 'n1' });
    const { value } = await first;
    expect(value).toEqual({
      event: 'order',
      data: { id: 7, at: '1970-01-01T00:00:00.000Z' },
      id: undefined,
    });
    if (value?.event === 'order') {
      expectTypeOf(value.data).toEqualTypeOf<{ id: number; at: string }>();
    }
    expect((await events.next()).value).toEqual({
      event: 'note',
      data: '42\nand more',
      id: 'n1',
    });
    await events.return();
    await vi.waitFor(() => expect(ended).toBe(1));
  });

  it('connects again where the stream left off', async () => {
    const headers = vi.fn(() => ({ authorization: 'Bearer fresh' }));
    const api = await client({ headers });
    const events = api.events('/live/orders/:shop', {
      params: { shop: 7 },
      reconnect: FAST,
    });
    const first = events.next();
    const sink = await streaming();
    sink.send({ event: 'note', data: 'one', id: '1' });
    sink.close();
    expect((await first).value?.data).toBe('one');
    const second = events.next();
    (await streaming(2)).send({ event: 'note', data: 'two' });
    expect((await second).value).toEqual({
      event: 'note',
      data: 'two',
      id: '1',
    });
    expect(streams.map(({ seen }) => seen)).toEqual([undefined, '1']);
    expect(headers).toHaveBeenCalledTimes(2);
    await events.return();
  });

  it('ends with the stream when it should not reconnect', async () => {
    const api = await client();
    const events = api.events('/live/orders/:shop', {
      params: { shop: 7 },
      reconnect: false,
    });
    const first = events.next();
    (await streaming()).close();
    expect((await first).done).toBe(true);
  });

  it('ends quietly when aborted, connected or waiting', async () => {
    const api = await client();
    const controller = new AbortController();
    const options = {
      params: { shop: 7 },
      signal: controller.signal,
      reconnect: { delay: 60_000 },
    };
    const open = api.events('/live/orders/:shop', options).next();
    const waiting = api.events('/live/orders/:shop', options).next();
    (await streaming(2)).close();
    controller.abort();
    expect((await open).done).toBe(true);
    expect((await waiting).done).toBe(true);
    const late = api.events('/live/orders/:shop', options);
    expect((await late.next()).done).toBe(true);
  });

  it('exchanges typed messages, checked by the server', async () => {
    const api = await client();
    const received: unknown[] = [];
    const room = api.connect('/live/rooms/:room', {
      params: { room: 'lobby' },
      query: { as: 'ada' },
      open: (socket) => socket.send({ text: 'hi' }),
      message: (message) => {
        expectTypeOf(message).toEqualTypeOf<{ from: string; text: string }>();
        received.push(message);
      },
    });
    clients.push(room);
    expect(room.connected).toBe(false);
    expect(room.send({ text: 'too soon' })).toBe(false);
    await vi.waitFor(() =>
      expect(received).toEqual([{ from: 'ada@lobby', text: 'hi' }]),
    );
    expect(room.connected).toBe(true);
    expectTypeOf(room).toEqualTypeOf<ClientSocket<{ text: string }>>();
  });

  it('closes on a message it refuses, and does not reconnect', async () => {
    const api = await client();
    const closed = vi.fn<(closed: SocketClosed) => void>();
    clients.push(
      api.connect('/live/rooms/:room', {
        params: { room: 'lobby' },
        query: { as: 'ada' },
        reconnect: FAST,
        open: (socket) => socket.send({ text: 'far too long' }),
        close: closed,
      }),
    );
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(closed.mock.calls[0]?.[0]).toMatchObject({
      code: 1007,
      reconnecting: false,
    });
    expect(closed.mock.calls[0]?.[0].reason).toContain('invalid: text: ');
  });

  it('lets the route answer messages it refuses, in order', async () => {
    const api = await client();
    const received: string[] = [];
    clients.push(
      api.connect('/live/lenient', {
        open: (socket) => {
          socket.send('42');
          socket.send('no');
          socket.send('yes');
        },
        message: (text) => received.push(text),
      }),
    );
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received).toEqual([
      '42',
      expect.stringContaining('The message is invalid'),
      'yes',
    ]);
  });

  it('reconnects sockets that drop, until closed', async () => {
    const api = await client();
    const closes: SocketClosed[] = [];
    const open = vi.fn();
    const room = api.connect('/live/rooms/:room', {
      params: { room: 'lobby' },
      query: { as: 'ada' },
      reconnect: FAST,
      open,
      close: (closed) => closes.push(closed),
    });
    clients.push(room);
    (await connected()).close(1011, 'Oops');
    (await connected(2)).close(4001, 'Go away');
    await vi.waitFor(() => expect(closes).toHaveLength(2));
    expect(closes).toEqual([
      { code: 1011, reason: 'Oops', reconnecting: true },
      { code: 4001, reason: 'Go away', reconnecting: false },
    ]);
    expect(open).toHaveBeenCalledTimes(2);
    expect(room.send({ text: 'hi' })).toBe(false);
  });

  it('stops for good when closed or aborted', async () => {
    const api = await client();
    const controller = new AbortController();
    const closes: SocketClosed[] = [];
    const options = {
      params: { room: 'lobby' },
      query: { as: 'ada' },
      reconnect: FAST,
      signal: controller.signal,
      close: (closed: SocketClosed) => closes.push(closed),
    };
    const room = api.connect('/live/rooms/:room', options);
    await connected();
    room.close();
    await vi.waitFor(() => expect(closes).toHaveLength(1));
    api.connect('/live/rooms/:room', options);
    await connected(2);
    controller.abort();
    await vi.waitFor(() => expect(closes).toHaveLength(2));
    expect(closes.every(({ reconnecting }) => !reconnecting)).toBe(true);
    api.connect('/live/rooms/:room', options);
    expect(sockets).toHaveLength(2);
  });
});

describe('an event stream', () => {
  const answering = (
    ...answers: (() => Response)[]
  ): ReturnType<typeof createClient<typeof live>> =>
    createClient<typeof live>('http://test', {
      fetch: async () => {
        const answer = answers.shift();
        return answer === undefined
          ? Promise.reject(new TypeError('fetch failed'))
          : Promise.resolve(answer());
      },
    });

  const stream = (...chunks: string[]): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          for (const chunk of chunks) {
            controller.enqueue(new TextEncoder().encode(chunk));
          }
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );

  const options = { params: { shop: 1 }, reconnect: FAST } as const;

  async function read(
    api: ReturnType<typeof createClient<typeof live>>,
  ): Promise<unknown[]> {
    const found: unknown[] = [];
    for await (const { event, data, id } of api.events(
      '/live/orders/:shop',
      options,
    )) {
      found.push([event, data, id]);
    }
    return found;
  }

  const gone = (): Response => new Response(null, { status: 204 });

  it('is read whatever the line ends and wherever it is cut', async () => {
    const api = answering(
      () =>
        stream(
          ': hello\r',
          '\nid: 1\r\nevent: no',
          'te\r\ndata: "a\r\ndata:b"\r\n\r\nretry: 5\n\n',
          'event: empty\n\nid\ndata:"c"\r\rdata: "cut off"',
        ),
      gone,
    );
    await expect(read(api)).rejects.toThrow(SyntaxError);
    const whole = answering(
      () =>
        stream(
          ': hello\r',
          '\nid: 1\r\nevent: no',
          'te\r\ndata: ["a",\r\ndata:"b"]\r\n\r\nretry: 5\n\n',
          'event: empty\n\nid\ndata:"c"\n\ndata: "cut off"',
        ),
      gone,
    );
    expect(await read(whole)).toEqual([
      ['note', ['a', 'b'], '1'],
      ['message', 'c', ''],
    ]);
  });

  it('is tried again after temporary failures, and no others', async () => {
    const problem = (status: number) => () =>
      Response.json({ detail: 'No.' }, { status });
    const retried = answering(problem(503), () => stream('data: 1\n\n'), gone);
    expect(await read(retried)).toEqual([['message', 1, undefined]]);
    const refused = await read(answering(problem(401))).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(HttpClientError);
    expect(refused).toMatchObject({ status: 401, body: { detail: 'No.' } });
    await expect(read(answering(() => Response.json([])))).rejects.toThrow(
      'not an event stream',
    );
  });

  it('is only for the routes that declare one', () => {
    type Api = Client<EndpointsOf<typeof live>>;
    expectTypeOf<Parameters<Api['get']>[0]>().toEqualTypeOf<never>();
    expectTypeOf<
      Parameters<Api['events']>[0]
    >().toEqualTypeOf<'/live/orders/:shop'>();
    expectTypeOf<Parameters<Api['connect']>[0]>().toEqualTypeOf<
      '/live/lenient' | '/live/rooms/:room'
    >();
    // @ts-expect-error the path has a parameter
    const connect = (): unknown => answering().connect('/live/rooms/:room', {});
    expect(connect).toThrow('needs the "room" parameter');
  });

  it('opens sockets with what the client is given', () => {
    const webSocket = vi.fn((url: string, protocols: string[]) => {
      throw new Error(`${url} ${protocols.join()}`);
    });
    const api = createClient<typeof live>('https://example.com/api', {
      webSocket,
    });
    expect(() =>
      api.connect('/live/rooms/:room', {
        params: { room: 'a b' },
        query: { as: 'ada' },
        protocols: ['v2', 'v1'],
      }),
    ).toThrow('wss://example.com/api/live/rooms/a%20b?as=ada v2,v1');
  });

  it('is in the OpenAPI document', () => {
    const document = buildOpenApi(compileRoutes([live]), {
      title: 'Live',
      version: '1',
    });
    expect(document.paths['/live/orders/{shop}']['get']).toMatchObject({
      responses: {
        200: {
          description: 'A stream of server-sent events: order, note.',
          content: { 'text/event-stream': {} },
        },
      },
    });
  });
});
