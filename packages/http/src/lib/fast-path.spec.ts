import { once } from 'node:events';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  inject,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  conflict,
  HttpRequest,
  HttpServer,
  mapError,
  provideErrorMappers,
  provideHttp,
  provideRoutes,
  routes,
  type RouteTree,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();
const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

interface StartOptions {
  readonly transport: string;
  readonly http?: Record<string, unknown>;
  readonly providers?: Provider[];
}

async function start(
  tree: RouteTree,
  { transport, http, providers = [] }: StartOptions,
): Promise<{
  url: string;
  port: number;
  server: HttpServer;
  logs: LogRecord[];
}> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { transport, port: 0, host: '127.0.0.1', ...http },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      ...providers,
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  const server = app.injector.get(HttpServer);
  const port = server.port ?? 0;
  return { url: `http://127.0.0.1:${port}`, port, server, logs };
}

async function exchange(port: number, text: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  const chunks: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => chunks.push(chunk));
  socket.on('error', () => undefined);
  await once(socket, 'connect');
  socket.write(text);
  await Promise.race([once(socket, 'close'), sleep(300)]);
  socket.destroy();
  return Buffer.concat(chunks).toString();
}

class Taken extends Error {}

class Caller {
  readonly agent = inject(HttpRequest).header('user-agent');
}

describe.each(TRANSPORTS)('handlers that answer at once (%s)', (transport) => {
  it('answers pipelined requests in order on one connection', async () => {
    const tree = routes('/', (r) => [
      r.get('/:id', { handler: ({ params }) => `item ${params.id}` }),
    ]);
    const { port } = await start(tree, { transport });

    const answer = await exchange(
      port,
      'GET /1 HTTP/1.1\r\nhost: a\r\n\r\nGET /2 HTTP/1.1\r\nhost: a\r\n\r\n',
    );

    expect(answer.match(/item \d/g)).toEqual(['item 1', 'item 2']);
  });

  it('keeps the connection usable when the handler ignores the body', async () => {
    const tree = routes('/', (r) => [
      r.post('/', { handler: () => 'ignored' }),
      r.get('/', { handler: () => 'next' }),
    ]);
    const { port } = await start(tree, { transport });

    const answer = await exchange(
      port,
      'POST / HTTP/1.1\r\nhost: a\r\ncontent-length: 5\r\n\r\nhelloGET / HTTP/1.1\r\nhost: a\r\n\r\n',
    );

    expect(answer).toContain('ignored');
    expect(answer).toContain('next');
  });

  it('lets a handler read its request after answering', async () => {
    const read = Promise.withResolvers<unknown>();
    const tree = routes('/', (r) => [
      r.get('/', {
        handler: ({ request }) => {
          setTimeout(() => {
            read.resolve([request.header('x-many'), request.clientIp]);
          }, 10);
          return 'ok';
        },
      }),
    ]);
    const { port } = await start(tree, { transport });

    await exchange(
      port,
      'GET / HTTP/1.1\r\nhost: a\r\nx-many: 1\r\nx-many: 2\r\n\r\n',
    );

    expect(await read.promise).toEqual(['1, 2', '127.0.0.1']);
  });

  it('gives request providers and error mappers the request', async () => {
    const seen: unknown[] = [];
    const tree = routes('/', (r) => [
      r.get('/caller', {
        providers: [Caller],
        handler: () => inject(Caller).agent,
      }),
      r.get('/taken', {
        handler: () => {
          throw new Taken('Taken.');
        },
      }),
    ]);
    const { url } = await start(tree, {
      transport,
      providers: [
        provideErrorMappers(
          mapError(Taken, (error, request) => {
            setTimeout(() => seen.push(request.header('user-agent')), 10);
            return conflict(error.message);
          }),
        ),
      ],
    });
    const headers = { 'user-agent': 'spec' };

    const caller = await fetch(`${url}/caller`, { headers });
    const taken = await fetch(`${url}/taken`, { headers });

    expect(await caller.text()).toBe('spec');
    expect(taken.status).toBe(409);
    await expect.poll(() => seen).toEqual(['spec']);
  });

  it('keeps a valid request id and replaces repeated ones', async () => {
    const tree = routes('/', (r) => [r.get('/', { handler: () => 'ok' })]);
    const { port, url } = await start(tree, { transport });

    const kept = await fetch(url, { headers: { 'x-request-id': 'abc' } });
    const repeated = await exchange(
      port,
      'GET / HTTP/1.1\r\nhost: a\r\nx-request-id: abc\r\nx-request-id: def\r\n\r\n',
    );

    expect(kept.headers.get('x-request-id')).toBe('abc');
    expect(repeated).toMatch(/x-request-id: [\da-f]{8}-/i);
  });
});

describe.runIf(TRANSPORTS.includes('uws'))('the uws request', () => {
  it('closes the connection after an ignored body over the limit', async () => {
    const tree = routes('/', (r) => [r.post('/', { handler: () => 'ok' })]);
    const { port } = await start(tree, {
      transport: 'uws',
      http: { bodyLimit: 10 },
    });

    const answer = await exchange(
      port,
      'POST / HTTP/1.1\r\nhost: a\r\ncontent-length: 5000\r\n\r\nhello',
    );

    expect(answer.toLowerCase()).toContain('connection: close');
  });

  it('says how to keep a request that is read too late', async () => {
    const read = Promise.withResolvers<unknown>();
    const tree = routes('/', (r) => [
      r.get('/', {
        handler: (context) => {
          setTimeout(() => {
            try {
              read.resolve(context.request.headers);
            } catch (error) {
              read.resolve(error);
            }
          }, 10);
          return 'ok';
        },
      }),
    ]);
    const { url } = await start(tree, { transport: 'uws' });

    await fetch(url);

    expect(String(await read.promise)).toContain('before the handler returns');
  });
});

describe('request deadlines', () => {
  it('times each request from its own start', async () => {
    const tree = routes('/', (r) => [
      r.get('/slow', {
        handler: async ({ signal }) => {
          await once(signal, 'abort');
          return 'late';
        },
      }),
      r.get('/quick', {
        handler: async ({ signal }) => {
          await sleep(120);
          return { aborted: signal.aborted };
        },
      }),
    ]);
    const { server } = await start(tree, {
      transport: 'none',
      http: { requestTimeout: '200ms' },
    });
    const timed = async (
      path: string,
    ): Promise<{ status: number; ms: number }> => {
      const started = performance.now();
      const { status } = await server.request({ path });
      return { status, ms: performance.now() - started };
    };

    const first = timed('/slow');
    await sleep(100);
    const second = timed('/slow');
    const quick = server.request({ path: '/quick' });

    for (const { status, ms } of await Promise.all([first, second])) {
      expect(status).toBe(503);
      expect(ms).toBeGreaterThan(190);
      expect(ms).toBeLessThan(290);
    }
    expect((await quick).text()).toBe('{"aborted":false}');
  });
});
