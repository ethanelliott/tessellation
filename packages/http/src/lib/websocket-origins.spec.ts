import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket as Client } from 'ws';

import { HttpServer, provideHttp, provideRoutes, routes } from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();

const apps: Application[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const tree = routes('/ws', (r) => [
  r.websocket('/echo', {
    message: (socket, message) => {
      socket.send(message);
    },
  }),
]);

describe.each(TRANSPORTS)('WebSocket origins over %s', (transport) => {
  async function start(http: Record<string, unknown> = {}): Promise<string> {
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport, ...http },
          logging: { level: 'error' },
        }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    return `127.0.0.1:${app.injector.get(HttpServer).port}`;
  }

  function status(
    base: string,
    headers: Record<string, string>,
  ): Promise<number> {
    const client = new Client(`ws://${base}/ws/echo`, { headers });
    clients.push(client);
    return new Promise((resolve, reject) => {
      client.once('open', () => resolve(101));
      client.once('unexpected-response', (_request, response) =>
        resolve(response.statusCode ?? 0),
      );
      client.once('error', reject);
    });
  }

  it('refuses browsers on other origins, unless listed in cors.origins', async () => {
    const base = await start({
      cors: { origins: ['https://app.example.com'] },
    });

    expect(await status(base, { origin: 'https://evil.example' })).toBe(403);
    expect(await status(base, { origin: 'null' })).toBe(403);
    expect(await status(base, {})).toBe(101);
    expect(await status(base, { origin: `http://${base}` })).toBe(101);
    expect(await status(base, { origin: 'https://app.example.com' })).toBe(101);
  });

  it('takes http.websocket.origins over cors.origins', async () => {
    const base = await start({
      cors: { origins: ['https://app.example.com'] },
      websocket: { origins: ['https://*.example.org'] },
    });

    expect(await status(base, { origin: 'https://app.example.com' })).toBe(403);
    expect(await status(base, { origin: 'https://chat.example.org' })).toBe(
      101,
    );
  });

  it('lets any origin through with *', async () => {
    const base = await start({ websocket: { origins: ['*'] } });

    expect(await status(base, { origin: 'https://evil.example' })).toBe(101);
  });

  it('compares the origin with x-forwarded-host behind a trusted proxy', async () => {
    const behindProxy = {
      origin: 'https://public.example.com',
      'x-forwarded-host': 'public.example.com',
    };

    expect(await status(await start({ trustProxy: 1 }), behindProxy)).toBe(101);
    expect(await status(await start(), behindProxy)).toBe(403);
  });
});
