import { definePresence, defineTopic, inject } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import {
  apiKeyAuth,
  authenticated,
  type EventSink,
  HttpServer,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  sse,
  type WebSocketConnection,
} from '../index.js';
import { type TestClient, testClient } from '../testing.js';

interface Order {
  readonly owner: string;
}

const Orders = defineTopic<Order>('orders');
const Desk = definePresence<string>('desk');

const isMine = ({ owner }: Order): boolean => owner === principal().id;

class OrderLog {
  readonly publishers: string[] = [];

  constructor() {
    inject(Orders).subscribe(() => {
      this.publishers.push(principal().id);
    });
  }
}

const STREAMS: Record<string, (events: EventSink) => () => void> = {
  filter: (events) => events.subscribe(inject(Orders), { filter: isMine }),
  listener: (events) =>
    inject(Orders).subscribe((order) => {
      if (isMine(order)) {
        events.send({ data: order });
      }
    }),
  'filter after a service was created': (events) => {
    inject(OrderLog);
    return events.subscribe(inject(Orders), { filter: isMine });
  },
  'filter of a presence': (events) =>
    events.subscribe(inject(Desk), {
      replay: false,
      filter: (event) =>
        event.type !== 'members' && event.member.id === principal().id,
      encode: (event) =>
        JSON.stringify({ owner: 'member' in event ? event.member.id : '' }),
    }),
};

const SOCKETS: Record<string, (socket: WebSocketConnection) => () => void> = {
  filter: (socket) => socket.subscribe(inject(Orders), { filter: isMine }),
  listener: (socket) =>
    inject(Orders).subscribe((order) => {
      if (isMine(order)) {
        socket.send(JSON.stringify(order));
      }
    }),
};

const tree = routes('/', { middleware: [authenticated()] }, (r) => [
  ...Object.entries(STREAMS).map(([name, open]) =>
    r.get(`/streams/${encodeURIComponent(name)}`, { handler: () => sse(open) }),
  ),
  ...Object.entries(SOCKETS).map(([name, open]) =>
    r.websocket(`/sockets/${name}`, { open }),
  ),
  r.post('/orders', {
    handler: () => {
      const { id } = principal();
      inject(Orders).publish({ owner: id });
      inject(Desk).join({ key: 'front', id, value: id });
      return null;
    },
  }),
]);

const apps: TestApplication[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(): Promise<TestApplication> {
  const app = await createTestApplication({
    config: { http: { transport: 'node', port: 0, host: '127.0.0.1' } },
    providers: [
      provideAuth(
        apiKeyAuth({
          keys: { ada: 'key-for-ada-0001', bob: 'key-for-bob-0001' },
        }),
      ),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  return app;
}

const as = (app: TestApplication, user: string): TestClient =>
  testClient(app, { headers: { 'x-api-key': `key-for-${user}-0001` } });

async function orderAs(app: TestApplication, user: string): Promise<void> {
  const { status } = await as(app, user).post('/orders');
  expect(status).toBe(200);
}

async function firstEvent({ body }: Response): Promise<string> {
  let text = '';
  for await (const chunk of body as ReadableStream<Uint8Array>) {
    text += Buffer.from(chunk).toString();
    const data = /^data: (.*)$/m.exec(text)?.[1];
    if (data !== undefined) {
      return data;
    }
  }
  return 'ended';
}

describe('a listener of an event stream', () => {
  it.each(Object.keys(STREAMS))(
    'runs as who opened the stream: %s',
    async (name) => {
      const app = await start();
      const stream = await as(app, 'ada').get(
        `/streams/${encodeURIComponent(name)}`,
      );
      const received = firstEvent(stream);

      await orderAs(app, 'bob');
      await orderAs(app, 'ada');

      expect(await received).toBe('{"owner":"ada"}');
    },
  );

  it('leaves services that it creates to run as who publishes', async () => {
    const app = await start();
    const path = encodeURIComponent('filter after a service was created');
    const stream = await as(app, 'ada').get(`/streams/${path}`);
    const received = firstEvent(stream);

    await orderAs(app, 'bob');
    await orderAs(app, 'ada');
    await received;

    expect(app.injector.get(OrderLog).publishers).toEqual(['bob', 'ada']);
  });
});

describe('a listener of a WebSocket', () => {
  it.each(Object.keys(SOCKETS))(
    'runs as who opened the socket: %s',
    async (name) => {
      const app = await start();
      const { port } = app.injector.get(HttpServer);
      const socket = new WebSocket(`ws://127.0.0.1:${port}/sockets/${name}`, {
        headers: { 'x-api-key': 'key-for-ada-0001' },
      });
      sockets.push(socket);
      const received = new Promise((resolve) => {
        socket.once('message', (data: Buffer) => {
          resolve(data.toString());
        });
      });
      await vi.waitFor(() => {
        expect(app.injector.get(Orders).subscriberCount).toBe(1);
      });

      await orderAs(app, 'bob');
      await orderAs(app, 'ada');

      expect(await received).toBe('{"owner":"ada"}');
    },
  );
});
