import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  definePresence,
  defineTopic,
  inject,
  LOG_SINK,
  Logger,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket as Client, type ClientOptions } from 'ws';
import { z } from 'zod';

import {
  apiKeyAuth,
  authenticated,
  HttpServer,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  sse,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';
import { compileRoutes } from './compile.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];
const clients: Client[] = [];
const floods: number[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const KEY = 'websocket-test-key';

interface Work {
  running: number;
  most: number;
  readonly log: string[];
  gate?: PromiseWithResolvers<void>;
}

let work: Work = { running: 0, most: 0, log: [] };

const Chat = defineTopic<{ room: string; text: string }, string>('chat', {
  key: (message) => message.room,
});

const Whispers = defineTopic<{ from: string; text: string }>('whispers');

const Here = definePresence<string>('here');

const shout = vi.fn(({ text }: { text: string }) => text.toUpperCase());

const tree = routes('/ws', (r) => [
  r.websocket('/shouts', {
    open: (socket) => {
      socket.subscribe(inject(Whispers), { encode: shout });
    },
  }),
  r.websocket('/whispers', {
    open: (socket) => {
      socket.subscribe(inject(Whispers), {
        filter: (whisper) => whisper.from !== socket.id,
        encode: (whisper) => whisper.text,
      });
    },
    message: (socket, message) => {
      inject(Whispers).publish({ from: socket.id, text: String(message) });
    },
  }),
  r.websocket('/here/:name', {
    upgrade: ({ params }) => params.name,
    open: (socket) => {
      const id = socket.data;
      const entry = socket.join(inject(Here), { key: 'a', id, value: id });
      entry.update(`${id}!`);
      socket.join(inject(Here), { key: 'b', id, value: id }).leave();
      socket.subscribe(inject(Here), { key: 'a' });
    },
    close: (socket) => {
      const id = socket.data;
      socket.join(inject(Here), { key: 'late', id, value: id }).update('x');
    },
  }),
  r.get('/here', {
    handler: () =>
      sse((events) => {
        events.join(inject(Here), { key: 'a', id: 'sse', value: 'sse' });
        events.subscribe(inject(Here), { key: 'a' });
      }),
  }),
  r.websocket('/echo', {
    message: (socket, message) => {
      socket.send(message);
    },
  }),
  r.websocket('/work', {
    message: async (_, message) => {
      work.running += 1;
      work.most = Math.max(work.most, work.running);
      work.log.push(String(message));
      await work.gate?.promise;
      await sleep(1);
      work.running -= 1;
    },
    close: () => {
      work.log.push('closed');
    },
  }),
  r.websocket('/graphql', {
    protocols: ['graphql-transport-ws', 'graphql-ws'],
    open: (socket) => {
      socket.send(
        `speaking ${socket.protocol === '' ? 'nothing' : socket.protocol}`,
      );
    },
  }),
  r.websocket('/rooms/:room', {
    params: z.object({ room: z.string().regex(/^[a-z]+$/) }),
    middleware: [authenticated()],
    upgrade: ({ params, request }) => ({
      room: params.room,
      user: principal().id,
      requestId: request.id,
    }),
    open: (socket) => {
      socket.subscribe(inject(Chat), {
        key: socket.data.room,
        encode: (message) => message.text,
      });
      socket.send(
        JSON.stringify({ joined: socket.data.room, as: socket.data.user }),
      );
    },
    message: (socket, message) => {
      inject(Logger).child('chat').info('message', { by: principal().id });
      inject(Chat).publish({
        room: socket.data.room,
        text: `${socket.data.user}: ${String(message)}`,
      });
    },
  }),
  r.websocket('/flood', {
    message: (socket) => {
      const chunk = 'x'.repeat(64 * 1024);
      let sent = 0;
      while (sent < 1000 && socket.send(chunk)) {
        sent += 1;
      }
      floods.push(sent);
    },
  }),
  r.websocket('/broken', {
    message: () => {
      throw new Error('handler bug');
    },
  }),
]);

describe.each(TRANSPORTS)('WebSockets over %s', (transport) => {
  async function start(http: Record<string, unknown> = {}): Promise<{
    app: Application;
    base: string;
    logs: LogRecord[];
  }> {
    const logs: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport, ...http },
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        provideAuth(apiKeyAuth({ keys: { ada: KEY, grace: `${KEY}-2` } })),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    return {
      app,
      base: `127.0.0.1:${app.injector.get(HttpServer).port}`,
      logs,
    };
  }

  const inboxes = new WeakMap<
    Client,
    { queue: string[]; waiting: ((m: string) => void)[] }
  >();

  function connect(
    url: string,
    {
      protocols = [],
      ...options
    }: ClientOptions & { protocols?: string[] } = {},
  ): Promise<Client> {
    const client = new Client(url, protocols, options);
    clients.push(client);
    const inbox = {
      queue: [] as string[],
      waiting: [] as ((m: string) => void)[],
    };
    inboxes.set(client, inbox);
    client.on('message', (data, isBinary) => {
      if (isBinary) {
        return;
      }
      const message = new TextDecoder().decode(
        Array.isArray(data) ? Buffer.concat(data) : data,
      );
      const waiter = inbox.waiting.shift();
      if (waiter === undefined) {
        inbox.queue.push(message);
      } else {
        waiter(message);
      }
    });
    return new Promise((resolve, reject) => {
      client.once('open', () => resolve(client));
      client.once('unexpected-response', (_request, response) =>
        reject(new Error(`HTTP ${response.statusCode}`)),
      );
      client.once('error', reject);
    });
  }

  function nextMessage(client: Client): Promise<string> {
    const inbox = inboxes.get(client);
    if (inbox === undefined) {
      throw new Error('Unknown client.');
    }
    const queued = inbox.queue.shift();
    return queued === undefined
      ? new Promise((resolve) => inbox.waiting.push(resolve))
      : Promise.resolve(queued);
  }

  it('echoes text and binary messages', async () => {
    const { base } = await start();
    const client = await connect(`ws://${base}/ws/echo`);

    const text = nextMessage(client);
    client.send('hello');
    expect(await text).toBe('hello');

    const binary = new Promise<Buffer>((resolve) =>
      client.once('message', (data, isBinary) => {
        expect(isBinary).toBe(true);
        resolve(data as Buffer);
      }),
    );
    client.send(Buffer.from([1, 2, 3]));
    expect([...(await binary)]).toEqual([1, 2, 3]);
  });

  it('authenticates and validates the upgrade like any request', async () => {
    const { base } = await start();

    await expect(connect(`ws://${base}/ws/rooms/lobby`)).rejects.toThrow(
      'HTTP 401',
    );
    await expect(
      connect(`ws://${base}/ws/rooms/BAD`, { headers: { 'x-api-key': KEY } }),
    ).rejects.toThrow('HTTP 400');
    await expect(connect(`ws://${base}/ws/nowhere`)).rejects.toThrow(
      'HTTP 404',
    );

    const client = await connect(`ws://${base}/ws/rooms/lobby`, {
      headers: { 'x-api-key': KEY },
    });
    expect(JSON.parse(await nextMessage(client))).toEqual({
      joined: 'lobby',
      as: 'ada',
    });
  });

  it('agrees on a subprotocol, and refuses clients that share none', async () => {
    const { base } = await start();
    const offer = (path: string, ...protocols: string[]): Promise<unknown> => {
      const client = new Client(`ws://${base}${path}`, protocols);
      clients.push(client);
      return new Promise((resolve, reject) => {
        client.once('open', () => resolve(client.protocol));
        client.once('unexpected-response', (_request, response) =>
          resolve(response.statusCode),
        );
        client.once('error', reject);
      });
    };

    expect(await offer('/ws/graphql', 'mqtt', 'graphql-ws')).toBe('graphql-ws');
    expect(await offer('/ws/graphql', 'mqtt')).toBe(400);
    expect(await offer('/ws/graphql')).toBe('');
    expect(await offer('/ws/echo', 'anything', 'else')).toBe('anything');

    const client = await connect(`ws://${base}/ws/graphql`, {
      protocols: ['graphql-ws'],
    });
    expect(await nextMessage(client)).toBe('speaking graphql-ws');
  });

  it('refuses protocols that could not be sent', () => {
    for (const protocols of [[], ['two words'], ['a,b']]) {
      expect(() =>
        compileRoutes([
          routes('/', (r) => [r.websocket('/chat', { protocols })]),
        ]),
      ).toThrow('/chat');
    }
  });

  it('answers plain requests to a WebSocket route with 426', async () => {
    const { base } = await start();

    const response = await fetch(`http://${base}/ws/echo`);

    expect(response.status).toBe(426);
    expect(response.headers.get('upgrade')).toBe('websocket');
  });

  it('publishes to topics, restoring the upgrade context in handlers', async () => {
    const { app, base, logs } = await start();
    const ada = await connect(`ws://${base}/ws/rooms/lobby`, {
      headers: { 'x-api-key': KEY, 'x-request-id': 'upgrade-1' },
    });
    await nextMessage(ada);
    const grace = await connect(`ws://${base}/ws/rooms/lobby`, {
      headers: { 'x-api-key': `${KEY}-2` },
    });
    await nextMessage(grace);

    const toBoth = Promise.all([nextMessage(ada), nextMessage(grace)]);
    ada.send('hi all');

    expect(await toBoth).toEqual(['ada: hi all', 'ada: hi all']);
    const chatLog = logs.find((record) => record.message === 'message');
    expect(chatLog?.fields).toMatchObject({
      by: 'ada',
      requestId: 'upgrade-1',
      principal: 'ada',
    });

    const both = Promise.all([nextMessage(ada), nextMessage(grace)]);
    app.injector.get(Chat).publish({ room: 'lobby', text: 'announcement' });
    expect(await both).toEqual(['announcement', 'announcement']);
  });

  it('encodes a value once for sockets that share an encoder', async () => {
    const { app, base } = await start();
    const whispers = app.injector.get(Whispers);
    const first = await connect(`ws://${base}/ws/shouts`);
    const second = await connect(`ws://${base}/ws/shouts`);
    await expect.poll(() => whispers.subscriberCount).toBe(2);
    shout.mockClear();

    const heard = Promise.all([nextMessage(first), nextMessage(second)]);
    whispers.publish({ from: 'server', text: 'hey' });

    expect(await heard).toEqual(['HEY', 'HEY']);
    expect(shout).toHaveBeenCalledTimes(1);
  });

  it('keeps someone present until the connection closes', async () => {
    const { app, base } = await start();
    const here = app.get(Here);
    const seen: string[] = [];
    here.subscribe((event) => {
      seen.push(
        event.type === 'members' ? '' : `${event.type} ${event.member.value}`,
      );
    });
    const ada = await connect(`ws://${base}/ws/here/ada`);
    const controller = new AbortController();
    const response = await fetch(`http://${base}/ws/here`, {
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(here.members('a')).toHaveLength(2));
    controller.abort();
    await vi.waitFor(() => expect(here.members('a')).toHaveLength(1));
    ada.close();
    await vi.waitFor(() => expect(here.keys()).toEqual([]));
    expect(seen).toEqual([
      'joined ada',
      'updated ada!',
      'joined ada',
      'left ada',
      'joined sse',
      'left sse',
      'left ada!',
    ]);
  });

  it("leaves out the values a filter rejects, such as a socket's own", async () => {
    const { app, base } = await start();
    const whispers = app.injector.get(Whispers);
    const ada = await connect(`ws://${base}/ws/whispers`);
    const grace = await connect(`ws://${base}/ws/whispers`);
    await expect.poll(() => whispers.subscriberCount).toBe(2);

    const adaNext = nextMessage(ada);
    const graceNext = nextMessage(grace);
    ada.send('psst');
    expect(await graceNext).toBe('psst');

    whispers.publish({ from: 'server', text: 'announcement' });
    expect(await adaNext).toBe('announcement');
  });

  it('ends topic subscriptions when the socket closes', async () => {
    const { app, base } = await start();
    const chat = app.injector.get(Chat);
    const ada = await connect(`ws://${base}/ws/rooms/lobby`, {
      headers: { 'x-api-key': KEY },
    });
    await nextMessage(ada);
    expect(chat.subscriberCount).toBe(1);

    ada.close();
    await expect.poll(() => chat.subscriberCount).toBe(0);
  });

  it('stops queueing for a client that does not read', async () => {
    floods.length = 0;
    const { base } = await start();
    const client = await connect(`ws://${base}/ws/flood`);
    client.pause();

    client.send('go');

    await expect.poll(() => floods).toHaveLength(1);
    expect(floods[0]).toBeGreaterThan(15);
    expect(floods[0]).toBeLessThan(1000);
  });

  it('handles a limited number of messages at once, and the others in turn', async () => {
    work = { running: 0, most: 0, log: [] };
    const { base } = await start({ websocket: { maxRunning: 10 } });
    const client = await connect(`ws://${base}/ws/work`);
    const sent = Array.from({ length: 2000 }, (_, index) => String(index));

    for (const message of sent) {
      client.send(message);
    }
    client.close();

    await expect.poll(() => work.log.at(-1)).toBe('closed');
    expect(work.log).toEqual([...sent, 'closed']);
    expect(work.most).toBe(10);
  });

  async function flood(idleTimeout: string): Promise<{
    client: Client;
    gate: PromiseWithResolvers<void>;
    closed: () => number | undefined;
  }> {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    work = { running: 0, most: 0, log: [], gate };
    const { base } = await start({
      websocket: { maxRunning: 1, idleTimeout },
    });
    const client = await connect(`ws://${base}/ws/work`);
    client.on('error', () => undefined);
    let code: number | undefined;
    client.once('close', (closed) => (code = closed));
    for (let sent = 0; sent < 400; sent += 1) {
      client.send('x'.repeat(50_000));
    }
    return { client, gate, closed: () => code };
  }

  it.runIf(transport === 'uws')(
    'closes a connection that has too many messages waiting with 1013',
    async () => {
      const { gate, closed } = await flood('8s');
      await expect.poll(closed).toBe(1013);
      gate.resolve();
      await expect.poll(() => work.running).toBe(0);
      expect(work.log.filter((entry) => entry !== 'closed')).toHaveLength(1);
    },
  );

  it.runIf(transport === 'node')(
    'reads no more messages while too many are waiting',
    async () => {
      const { client, gate, closed } = await flood('1s');
      await sleep(2000);
      expect(client.bufferedAmount).toBeGreaterThan(5_000_000);
      expect(work.log).toHaveLength(1);
      gate.resolve();
      await expect.poll(() => work.log, { timeout: 10_000 }).toHaveLength(400);
      expect(closed()).toBeUndefined();
    },
  );

  it('closes the connection with 1011 when a handler fails', async () => {
    const { base, logs } = await start();
    const client = await connect(`ws://${base}/ws/broken`);

    const closed = new Promise<number>((resolve) =>
      client.once('close', (code) => resolve(code)),
    );
    client.send('boom');

    expect(await closed).toBe(1011);
    expect(
      logs.find((record) => record.message === 'WebSocket handler failed')
        ?.fields,
    ).toMatchObject({
      event: 'message',
      route: '/ws/broken',
    });
  });

  it('closes connections with 1001 on shutdown', async () => {
    const { app, base } = await start();
    const client = await connect(`ws://${base}/ws/echo`);
    const closed = new Promise<number>((resolve) =>
      client.once('close', (code) => resolve(code)),
    );

    await app.stop();

    expect(await closed).toBe(1001);
  });

  it.runIf(transport === 'node')(
    'closes connections whose client stops answering pings',
    async () => {
      const { base } = await start({ websocket: { idleTimeout: '200ms' } });
      const silent = await connect(`ws://${base}/ws/echo`, { autoPong: false });
      const live = await connect(`ws://${base}/ws/echo`);
      let pings = 0;
      live.on('ping', () => pings++);
      const started = Date.now();
      const closed = new Promise<number>((resolve) =>
        silent.once('close', (code) => resolve(code)),
      );

      expect(await closed).toBe(1006);
      expect(Date.now() - started).toBeLessThan(1000);

      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(pings).toBeGreaterThanOrEqual(2);
      expect(live.readyState).toBe(Client.OPEN);
      const echoed = nextMessage(live);
      live.send('still here');
      expect(await echoed).toBe('still here');
    },
  );

  it.runIf(transport === 'node')(
    'keeps silent connections when the idle timeout is 0',
    async () => {
      const { base } = await start({ websocket: { idleTimeout: 0 } });
      const silent = await connect(`ws://${base}/ws/echo`, { autoPong: false });
      let pinged = false;
      silent.on('ping', () => (pinged = true));

      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(pinged).toBe(false);
      expect(silent.readyState).toBe(Client.OPEN);
    },
  );
});
