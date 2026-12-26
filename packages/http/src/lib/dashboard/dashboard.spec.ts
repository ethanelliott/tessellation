import { createHash } from 'node:crypto';

import {
  defineConfig,
  inject,
  Logger,
  provideConfig,
  provideJob,
  settings,
  Tracer,
} from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type DashboardOptions, provideDashboard } from '../../dashboard.js';
import {
  HttpServer,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  reply,
  routes,
} from '../../index.js';
import { testTransports } from '../../test-support/transports.js';
import { testClient, type TestClient } from '../../testing.js';
import { DashboardHistory } from './history.js';

const TRANSPORTS = await testTransports();
const PROFILES = [
  { kind: 'cpu', file: 'cpuprofile' },
  { kind: 'memory', file: 'heapprofile' },
].filter(({ kind }) => kind === 'cpu' || process.versions['bun'] === undefined);

const ShopConfig = defineConfig('shop', {
  name: settings.string(),
  key: settings.secret(),
  apiKey: settings.string(),
  url: settings.string(),
  partners: settings.list(
    settings.nested({
      name: settings.string(),
      signingKeys: settings.record(settings.string()),
    }),
  ),
});

const apps: TestApplication[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const ran = vi.fn();

const shop = routes('/orders', (r) => [
  r.get('/:id', {
    name: 'order',
    summary: 'One order',
    handler: async ({ params }) => {
      const tracer = inject(Tracer);
      inject(Logger)
        .child('shop')
        .warn('Looking <b>up</b>', { password: 'hunter2' });
      for (let line = 0; line < 4; line += 1) {
        await tracer.span('db SELECT', () => Promise.resolve(), {
          kind: 'client',
          attributes: { 'db.query.text': 'select * from lines where id = $1' },
        });
      }
      return { id: params.id };
    },
  }),
  r.get('/', {
    handler: () => {
      throw new Error('No orders today');
    },
  }),
]);

async function start(
  options: DashboardOptions = { enabled: true },
  config: Record<string, unknown> = {},
): Promise<{ app: TestApplication; client: TestClient }> {
  const app = await createTestApplication({
    config: {
      shop: {
        name: 'Books',
        key: 'sk-live',
        apiKey: 'ak-live',
        url: 'https://ada:pw-live@shop.test',
        partners: [{ name: 'Post', signingKeys: { ada: 'pk-live' } }],
      },
      ...config,
    },
    providers: [
      provideConfig(ShopConfig),
      provideRoutes(shop),
      provideJob({
        name: 'close day',
        schedule: { cron: '0 0 1 1 *' },
        run: ran,
      }),
      provideDashboard(options),
      provideHttp({ prefix: '/api' }),
    ],
  });
  apps.push(app);
  return { app, client: testClient(app) };
}

async function page(client: TestClient, path: string): Promise<string> {
  const response = await client.get(path);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(response.headers.get('content-security-policy')).toContain(
    "default-src 'none'",
  );
  return response.text();
}

describe('provideDashboard()', () => {
  it('shows what a request did', async () => {
    const { client } = await start();
    await client.get('/api/orders/7');
    await client.get('/api/orders');

    const activity = await page(client, '/dashboard');
    expect(activity).toContain('GET /api/orders/7');
    expect(activity).toContain('<span class="bad">500</span>');
    expect(await page(client, '/dashboard?failed=true')).not.toContain(
      'GET /api/orders/7',
    );
    expect(await page(client, '/dashboard?search=ORDERS/7')).toContain(
      'GET /api/orders/7',
    );

    const [, trace = ''] =
      /href="([^"]+)">GET \/api\/orders\/7</.exec(activity) ?? [];
    const details = await page(client, trace);
    expect(details).toContain('GET /api/orders/:id');
    expect(details.match(/db SELECT/g)).toHaveLength(4);
    expect(details).toContain('4×');
    expect(details).toContain('Looking &lt;b&gt;up&lt;/b&gt;');
    expect(details).not.toContain('hunter2');
    expect((await client.get('/dashboard/traces/none')).status).toBe(404);
  });

  it('allows its own script, and no other', async () => {
    const { client } = await start();
    const response = await client.get('/dashboard');
    const [, script = ''] =
      /<script type="module">(.*?)<\/script>/s.exec(await response.text()) ??
      [];

    expect(script).toContain('EventSource');
    expect(response.headers.get('content-security-policy')).toContain(
      `script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`,
    );
  });

  it('keeps no more than it is told to, and nothing about itself', async () => {
    const { client } = await start({ enabled: true, history: 2 });
    for (const id of ['1', '2', '3']) {
      await client.get(`/api/orders/${id}`);
    }
    await page(client, '/dashboard');

    const activity = await page(client, '/dashboard');
    expect(activity.match(/GET \/api\/orders\/\d/g)).toEqual([
      'GET /api/orders/3',
      'GET /api/orders/2',
    ]);
    expect(activity).not.toContain('GET /dashboard');
  });

  it('keeps no more when every request has the same trace', async () => {
    const { app, client } = await start({ enabled: true, history: 2 });
    const traceId = 'ab'.repeat(16);
    const headers = { traceparent: `00-${traceId}-${'cd'.repeat(8)}-01` };
    for (let id = 1; id <= 510; id += 1) {
      await client.get(`/api/orders/${id}`, { headers });
    }

    const activity = await page(client, '/dashboard');
    expect(activity.match(/GET \/api\/orders\/\d+/g)).toEqual([
      'GET /api/orders/510',
      'GET /api/orders/509',
    ]);
    const kept = app.get(DashboardHistory).find(traceId);
    expect(kept?.root.attributes['url.path']).toBe('/api/orders/11');
    expect(kept?.spans.length).toBeLessThanOrEqual(1000);
  });

  it('shows logs from a level up', async () => {
    const { client } = await start();
    await client.get('/api/orders/7');

    expect(await page(client, '/dashboard/logs?search=looking')).toContain(
      'Looking',
    );
    const errors = await page(client, '/dashboard/logs?level=error');
    expect(errors).not.toContain('Looking');
  });

  it('shows routes, health and configuration without secrets', async () => {
    const { client } = await start();

    const listed = await page(client, '/dashboard/routes');
    expect(listed).toContain('/api/orders/:id');
    expect(listed).toContain('One order');
    expect(await page(client, '/dashboard/health')).toContain('http-load');
    const config = await page(client, '/dashboard/config');
    expect(config).toContain('Books');
    expect(config).toContain('Post');
    expect(config).not.toMatch(/(?:sk|ak|pw|pk)-live/);
  });

  it('runs jobs', async () => {
    const { client } = await start();
    expect(await page(client, '/dashboard/jobs')).toContain('close day');

    const response = await client.post('/dashboard/jobs/close%20day/run');

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/dashboard/jobs');
    await vi.waitFor(() => {
      expect(ran).toHaveBeenCalledOnce();
    });
    expect(await page(client, '/dashboard')).toContain('job close day');
    expect(await page(client, '/dashboard/jobs')).toContain('success');
    expect((await client.post('/dashboard/jobs/none/run')).status).toBe(404);
  });

  it('is not there unless it is turned on', async () => {
    const { client, app } = await start({});

    expect((await client.get('/dashboard')).status).toBe(404);
    expect(app.injector.get(Tracer).enabled).toBe(false);
  });

  it('answers only this machine, and only its own pages', async () => {
    const { app, client } = await start();
    const status = async (
      headers: Record<string, string>,
      remoteAddress = '127.0.0.1',
    ): Promise<number> => {
      const server = app.injector.get(HttpServer);
      const response = await server.request({
        path: '/dashboard/config',
        headers,
        remoteAddress,
      });
      return response.status;
    };

    expect(await status({ host: 'localhost:3000' })).toBe(200);
    expect(await status({ host: '[::1]:3000' }, '::1')).toBe(200);
    expect(await status({ host: '127.0.0.1' }, '::ffff:127.0.0.1')).toBe(200);
    expect(await status({ host: 'localhost' }, '192.168.1.4')).toBe(403);
    expect(await status({ host: 'rebound.example' })).toBe(403);
    expect(await status({ 'x-forwarded-for': '10.0.0.1' })).toBe(403);
    expect(await status({ 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await status({ 'sec-fetch-site': 'same-site' })).toBe(403);
    expect(await status({ 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(
      await status({ host: 'localhost:1', origin: 'http://localhost:2' }),
    ).toBe(403);
    const forged = await client.post('/dashboard/jobs/close%20day/run', '', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(forged.status).toBe(403);
  });

  it('can be opened to others, with middleware of its own', async () => {
    const { app } = await start({
      enabled: true,
      localOnly: false,
      path: '/ops/console',
      middleware: [
        (context, next) =>
          context.request.header('x-ops') === 'yes'
            ? next()
            : reply(401, 'Who are you?'),
      ],
    });
    const server = app.injector.get(HttpServer);
    const from = { path: '/ops/console', remoteAddress: '192.168.1.4' };

    expect((await server.request(from)).status).toBe(401);
    const allowed = await server.request({
      ...from,
      headers: { 'x-ops': 'yes', host: 'ops.example' },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.text()).toContain('/ops/console/logs');
  });

  it('warns when it is open to anyone', async () => {
    const { app } = await start({ enabled: true, localOnly: false });

    expect(app.logs.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('The dashboard is open to anyone'),
    );
  });

  it('runs without the middleware and access log of the server', async () => {
    const seen = vi.fn();
    const app = await createTestApplication({
      config: { http: { accessLog: true } },
      providers: [
        provideHttpMiddleware((_context, next) => {
          seen();
          return next();
        }),
        provideRoutes(shop),
        provideDashboard({ enabled: true }),
        provideHttp(),
      ],
    });
    apps.push(app);

    await page(testClient(app), '/dashboard');
    await page(testClient(app), '/dashboard/jobs');

    expect(seen).not.toHaveBeenCalled();
    expect(app.logs.map(({ message }) => message)).not.toContain('Request');
  });
});

describe.each(TRANSPORTS)('the dashboard over %s', (transport) => {
  it('says when something new has happened', async () => {
    const { app } = await start(
      { enabled: true },
      { http: { transport, port: 0, host: '127.0.0.1' } },
    );
    const { port } = app.injector.get(HttpServer);
    const url = `http://127.0.0.1:${port}`;
    const stream = await fetch(`${url}/dashboard/changes`);
    const reader = stream.body
      ?.pipeThrough(new TextDecoderStream())
      .getReader();

    await fetch(`${url}/dashboard`);
    await fetch(`${url}/api/orders/7`);

    let received = '';
    while (!received.includes('event: change')) {
      received += (await reader?.read())?.value ?? '';
    }
    await reader?.cancel();
    expect(received).toContain('event: change');
  });

  it.each(PROFILES)(
    'records a $kind profile to look at and to download',
    async ({ kind, file }) => {
      const { client } = await start();
      expect((await client.get('/dashboard/profile/download')).status).toBe(
        404,
      );
      const record = (body: string): Promise<Response> =>
        client.fetch('/dashboard/profile', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
      expect((await record(`kind=${kind}&seconds=3600`)).status).toBe(400);
      expect((await record(`kind=${kind}&seconds=0.2`)).status).toBe(303);
      const waiting = await client.get('/dashboard/profile');
      expect(waiting.headers.get('refresh')).toBe('1');
      expect(await waiting.text()).toContain('Recording.');
      const kept = Array.from({ length: 200_000 }, (_, id) => ({ id }));
      await vi.waitFor(async () => {
        const page = await (await client.get('/dashboard/profile')).text();
        expect(page).toContain(`.${file}</a>`);
        expect(page).toContain('class="flame"');
      });
      const download = await client.get('/dashboard/profile/download');
      expect(download.headers.get('content-disposition')).toContain(file);
      expect(kept).toHaveLength(200_000);
      expect(await download.json()).toBeTypeOf('object');
    },
  );
});
