import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import {
  type HttpRequest,
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
  stream,
  upload,
} from '../../index.js';

const onBun = process.versions['bun'] !== undefined;
const SLOWER_THAN_KEEP_ALIVE = 6000;

const LARGE = 30_000_000;

const kept: HttpRequest[] = [];

const tree = routes('/', (r) => [
  r.get('/slow', {
    handler: async () => {
      await sleep(SLOWER_THAN_KEEP_ALIVE);
      return 'slow';
    },
  }),
  r.get('/keep', {
    handler: ({ request }) => {
      kept.push(request);
      return 'kept';
    },
  }),
  r.post('/upload', {
    body: upload(),
    handler: async ({ body }) => (await body.text()).length,
  }),
  r.get('/large', {
    handler: () =>
      stream(
        (async function* () {
          for (let sent = 0; sent < LARGE; sent += 100_000) {
            yield 'x'.repeat(100_000);
          }
        })(),
      ),
  }),
]);

function start(): ReturnType<typeof createTestApplication> {
  return createTestApplication({
    config: {
      http: {
        host: '127.0.0.1',
        port: 0,
        transport: 'bun',
        keepAliveTimeout: '1s',
        sendTimeout: '1s',
        receiveTimeout: '300ms',
      },
    },
    providers: [provideRoutes(tree), provideHttp()],
  });
}

function send(port: number | undefined, path: string): Socket {
  const socket = connect(port ?? 0, '127.0.0.1');
  socket.write(`GET ${path} HTTP/1.1\r\nHost: example.com\r\n\r\n`);
  return socket;
}

describe.runIf(onBun)('transport: bun', () => {
  it('answers a handler slower than the keep-alive timeout, then closes the idle connection', async () => {
    await using app = await start();
    const socket = send(app.get(HttpServer).port, '/slow');
    const closed = once(socket, 'close');

    const [answer] = (await once(socket, 'data')) as [Buffer];
    expect(answer.toString()).toContain('200 OK');
    await closed;
  }, 20_000);

  it('keeps the headers and address of a request after its answer', async () => {
    await using app = await start();
    const socket = send(app.get(HttpServer).port, '/keep');
    await once(socket, 'data');
    await sleep(50);

    expect(kept[0].header('host')).toBe('example.com');
    expect(kept[0].clientIp).toBe('127.0.0.1');
    socket.destroy();
  });

  it('answers an upload that stalls with 408 and closes the connection', async () => {
    await using app = await start();
    const socket = connect(app.get(HttpServer).port ?? 0, '127.0.0.1');
    const closed = once(socket, 'close');
    socket.write(
      'POST /upload HTTP/1.1\r\nHost: example.com\r\nContent-Length: 50\r\n\r\nabc',
    );

    const [answer] = (await once(socket, 'data')) as [Buffer];
    expect(answer.toString()).toContain('HTTP/1.1 408');
    await closed;
  });

  it('closes the connection of a client that stops reading a stream', async () => {
    await using app = await start();
    const socket = send(app.get(HttpServer).port, '/large');
    socket.on('error', () => undefined);
    socket.pause();
    await sleep(SLOWER_THAN_KEEP_ALIVE);

    let received = 0;
    socket.on('data', (chunk: Buffer) => (received += chunk.byteLength));
    socket.resume();
    await once(socket, 'close');
    expect(received).toBeLessThan(LARGE);
  }, 20_000);
});

describe.runIf(!onBun)('transport: bun on Node.js', () => {
  it('says that it needs Bun', async () => {
    await expect(start()).rejects.toThrow(/only works on Bun/);
  });
});
