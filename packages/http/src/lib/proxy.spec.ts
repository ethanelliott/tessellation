import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  type Application,
  createApplication,
  defineConfig,
  type FinishedSpan,
  inject,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfig,
  provideConfigValues,
  type Provider,
  provideTracing,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  forward,
  HttpServer,
  provideHttp,
  provideRoutes,
  proxy,
  routes,
  type RouteTree,
  unauthorized,
  upload,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const TRANSPORTS = await testTransports();

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

type Respond = (request: Seen, response: ServerResponse) => void;

const apps: Application[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function upstream(
  respond: Respond = (_, response) => {
    response.end('ok');
  },
): Promise<{ url: string; seen: Seen[]; server: Server }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      const entry = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body,
      };
      seen.push(entry);
      respond(entry, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, server };
}

async function start(
  tree: RouteTree,
  transport: string,
  extra: Provider[] = [],
): Promise<string> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', transport },
        logging: { level: 'error' },
      }),
      provideRoutes(tree),
      provideHttp(),
      ...extra,
    ],
  });
  apps.push(app);
  await app.start();
  return `http://127.0.0.1:${app.injector.get(HttpServer).port}`;
}

function rawGet(url: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(`${url}/`, { path }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

describe.each(TRANSPORTS)('Proxy over %s', (transport) => {
  it('refuses paths that would leave the target', async () => {
    const target = await upstream();
    const url = await start(
      proxy('/weight', { target: `${target.url}/api/weight/` }),
      transport,
    );

    const resolvedFirst = transport === 'bun';
    for (const [path, status] of [
      ['/weight/%2e%2e/%2e%2e/admin', resolvedFirst ? 404 : 400],
      ['/weight/.%2E/admin', resolvedFirst ? 404 : 400],
      ['/weight/a/../../admin', resolvedFirst ? 404 : 400],
      ['/weight/./admin', resolvedFirst ? 200 : 400],
      ['/weight/a/..%5Cadmin', 400],
    ] as const) {
      expect(await rawGet(url, path)).toBe(status);
    }
    expect(await rawGet(url, '/weight/a..b/.well-known')).toBe(200);
    expect(target.seen.map((seen) => seen.url)).toEqual([
      ...(resolvedFirst ? ['/api/weight/admin'] : []),
      '/api/weight/a..b/.well-known',
    ]);
  });

  it('forwards the rest of the path, the query and listed headers only', async () => {
    const spans: FinishedSpan[] = [];
    const target = await upstream((_, response) => {
      response.writeHead(201, {
        'content-type': 'application/json',
        etag: '"v1"',
        'x-internal': 'secret',
        'set-cookie': 'upstream=1',
      });
      response.end('{"saved":true}');
    });
    const url = await start(
      routes('/api', () => [proxy('/weight', { target: `${target.url}/v2` })]),
      transport,
      [provideTracing({ exporters: [{ export: (span) => spans.push(span) }] })],
    );

    const response = await fetch(
      `${url}/api/weight/a%2Fb/caf%C3%A9?days=7&tag=x%26y`,
      {
        headers: {
          authorization: 'Bearer token',
          'x-secret': 'no',
          cookie: 'session=1',
          accept: 'application/json',
          'x-forwarded-for': '10.0.0.9',
        },
      },
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ saved: true });
    expect(response.headers.get('etag')).toBe('"v1"');
    expect(response.headers.get('x-internal')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    const [seen] = target.seen;
    expect(seen.url).toBe('/v2/a%2Fb/caf%C3%A9?days=7&tag=x%26y');
    expect(seen.headers).toMatchObject({
      authorization: 'Bearer token',
      accept: 'application/json',
      'x-forwarded-for': '10.0.0.9, 127.0.0.1',
      'x-forwarded-host': url.slice('http://'.length),
    });
    expect(seen.headers['x-secret']).toBeUndefined();
    expect(seen.headers.cookie).toBeUndefined();
    const client = spans.find((span) => span.name === 'proxy GET');
    expect(client).toMatchObject({
      kind: 'client',
      attributes: { 'http.response.status_code': 201 },
    });
    expect(seen.headers['traceparent']).toContain(client?.spanId);
  });

  it('answers at its own path, and keeps a trailing slash', async () => {
    const target = await upstream();
    const url = await start(
      proxy('/weight', { target: `${target.url}/api` }),
      transport,
    );
    const paths = {
      '/weight': '/api/',
      '/weight/': '/api/',
      '/weight/a/': '/api/a/',
      '/weight/a%2Fb/%C3%A9/': '/api/a%2Fb/%C3%A9/',
      '/weight//a//b': '/api//a//b',
      [`/weight/${'a/'.repeat(2000)}`]: `/api/${'a/'.repeat(2000)}`,
    };

    for (const path of Object.keys(paths)) {
      expect(await rawGet(url, path)).toBe(200);
    }

    expect(target.seen.map((seen) => seen.url)).toEqual(Object.values(paths));
  });

  it('streams request bodies and passes upstream errors through', async () => {
    const target = await upstream((request, response) => {
      response.writeHead(request.method === 'PUT' ? 409 : 200, {
        'content-type': 'text/plain',
      });
      response.end(`${request.method} ${request.body.length}`);
    });
    const url = await start(proxy('/', { target: target.url }), transport);
    const big = 'x'.repeat(300_000);

    const posted = await fetch(`${url}/items`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: big,
    });
    const put = await fetch(`${url}/items/1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const deleted = await fetch(`${url}/items/1`, { method: 'DELETE' });

    expect(await posted.text()).toBe('POST 300000');
    expect(target.seen[0]?.headers['content-type']).toBe('text/plain');
    expect(put.status).toBe(409);
    expect(await put.text()).toBe('PUT 2');
    expect(await deleted.text()).toBe('DELETE 0');
  });

  it('streams server-sent events, and closes upstream when the client leaves', async () => {
    const closed: PromiseWithResolvers<void> = Promise.withResolvers();
    const target = await upstream((_, response) => {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      response.write('data: first\n\n');
      response.on('close', () => {
        closed.resolve();
      });
    });
    const url = await start(proxy('/live', { target: target.url }), transport);
    const controller = new AbortController();

    const response = await fetch(`${url}/live/events`, {
      signal: controller.signal,
    });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const { value } = await reader.read();

    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(new TextDecoder().decode(value)).toBe('data: first\n\n');
    controller.abort();
    await expect(closed.promise).resolves.toBeUndefined();
  });

  it('reads its target from the settings, and says which upstream failed', async () => {
    const Services = defineConfig(
      'services',
      z.object({ weather: z.url(), gone: z.url(), wrong: z.string() }),
    );
    const weather = await upstream();
    const gone = await upstream();
    gone.server.close();
    const slow = await upstream(() => undefined);
    const spans: FinishedSpan[] = [];
    const url = await start(
      routes('/', () => [
        proxy('/weather', {
          name: 'weather',
          target: () => inject(Services).weather,
        }),
        proxy('/gone', { name: 'map', target: () => inject(Services).gone }),
        proxy('/slow', { name: 'mail', target: () => slow.url, timeout: 100 }),
        proxy('/wrong', { target: () => inject(Services).wrong }),
      ]),
      transport,
      [
        provideConfig(Services, {
          weather: `${weather.url}/api`,
          gone: gone.url,
          wrong: 'weather:3000',
        }),
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
      ],
    );
    const get = async (path: string): Promise<unknown> => {
      const response = await fetch(`${url}${path}`);
      return [response.status, await response.text()];
    };

    expect(await get('/weather/today?days=7')).toEqual([200, 'ok']);
    expect(weather.seen[0]?.url).toBe('/api/today?days=7');
    expect(await rawGet(url, '/weather/a/..%5Cadmin')).toBe(400);
    expect(await get('/gone/x')).toEqual([
      502,
      expect.stringContaining('The map service could not be reached.'),
    ]);
    expect(await get('/slow/x')).toEqual([
      504,
      expect.stringContaining('The mail service did not answer within 100ms.'),
    ]);
    expect(await get('/wrong/x')).toEqual([500, expect.any(String)]);
    expect(
      spans.filter(({ kind }) => kind === 'client').map(({ name }) => name),
    ).toEqual(['proxy GET weather', 'proxy GET map', 'proxy GET mail']);
  });

  it.each(['${services.weather}', 'weather:3000'])(
    'refuses the target %s',
    (target) => {
      expect(() => proxy('/weather', { target })).toThrow(
        "The target of proxy('/weather') has to be an HTTP URL",
      );
    },
  );

  it('asks upstream with another method, without the body', async () => {
    const { url, seen } = await upstream();
    const base = await start(
      routes('/', (r) => [
        r.post('/events', {
          handler: (context) => forward(context, `${url}/`, { method: 'GET' }),
        }),
        r.post('/uploads', {
          body: upload(),
          handler: (context) => forward(context, `${url}/`, { method: 'GET' }),
        }),
        r.get('/refresh', {
          handler: (context) => forward(context, `${url}/`, { method: 'POST' }),
        }),
      ]),
      transport,
    );
    const post = { method: 'POST', body: '{"a":1}' };

    for (const [path, init] of [
      ['/events', post],
      ['/uploads', post],
      ['/refresh', {}],
    ] as const) {
      const response = await fetch(`${base}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json' },
      });
      expect(await response.text()).toBe('ok');
    }

    expect(seen.map(({ method, body }) => [method, body])).toEqual([
      ['GET', ''],
      ['GET', ''],
      ['POST', ''],
    ]);
    expect(seen[0]?.headers).not.toHaveProperty('content-type');
  });

  it('answers 502 when the upstream is unreachable and 504 when it is slow', async () => {
    const logs: LogRecord[] = [];
    const slow = await upstream(() => undefined);
    const gone = await upstream();
    gone.server.close();
    const url = await start(
      routes('/', () => [
        proxy('/gone', { target: gone.url }),
        proxy('/slow', { target: slow.url, timeout: 100 }),
      ]),
      transport,
      [
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
      ],
    );

    const unreachable = await fetch(`${url}/gone/x`);
    const timedOut = await fetch(`${url}/slow/x`);

    expect(unreachable.status).toBe(502);
    expect(await unreachable.json()).toMatchObject({
      code: 'upstream_unreachable',
      detail: 'The upstream could not be reached.',
    });
    expect(timedOut.status).toBe(504);
    expect(await timedOut.json()).toMatchObject({
      code: 'upstream_timeout',
      detail: 'The upstream did not answer within 100ms.',
    });
    expect(logs.map(({ fields }) => (fields['err'] as Error).cause)).toEqual(
      [gone, slow].map(
        (target) =>
          expect.objectContaining({
            message: `The request to ${new URL(target.url).host} failed.`,
          }) as unknown,
      ),
    );
  });

  it('passes cookies when asked, and answers HEAD without a body', async () => {
    const target = await upstream((request, response) => {
      response.writeHead(200, {
        'content-type': 'text/plain',
        'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
      });
      response.end(request.method === 'HEAD' ? undefined : 'body');
    });
    const url = await start(
      proxy('/', { target: target.url, cookies: true }),
      transport,
    );

    const response = await fetch(`${url}/x`, {
      headers: { cookie: 'session=1' },
    });
    const head = await fetch(`${url}/x`, { method: 'HEAD' });

    expect(response.headers.getSetCookie()).toEqual([
      'a=1; Path=/',
      'b=2; Path=/',
    ]);
    expect(target.seen[0]?.headers.cookie).toBe('session=1');
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect(target.seen[1]?.method).toBe('HEAD');
  });

  it('passes redirects back without following them', async () => {
    const elsewhere = await upstream();
    const location = `${elsewhere.url}/latest/meta-data`;
    const target = await upstream((_, response) => {
      response.writeHead(302, { location }).end('moved');
    });
    const url = await start(
      proxy('/', { target: target.url, headers: { 'x-api-key': 'service' } }),
      transport,
    );

    const response = await fetch(`${url}/away`, { redirect: 'manual' });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(await response.text()).toBe('moved');
    expect(elsewhere.seen).toEqual([]);
  });

  it('leaves the query out of traces', async () => {
    const target = await upstream();
    const spans: FinishedSpan[] = [];
    const url = await start(
      proxy('/weight', { target: `${target.url}/api` }),
      transport,
      [provideTracing({ exporters: [{ export: (span) => spans.push(span) }] })],
    );

    await fetch(`${url}/weight/reset?token=secret`);

    expect(target.seen[0]?.url).toBe('/api/reset?token=secret');
    expect(
      spans.find(({ kind }) => kind === 'client')?.attributes['url.full'],
    ).toBe(`${target.url}/api/reset`);
    expect(JSON.stringify(spans)).not.toContain('secret');
  });

  it('runs middleware first, and forwards from a handler with its own headers', async () => {
    const target = await upstream((request, response) => {
      response.end(String(request.headers.authorization));
    });
    const url = await start(
      routes('/', (r) => [
        r.group(
          '/private',
          {
            middleware: [
              ({ request }, next) =>
                request.header('authorization') === undefined
                  ? Promise.reject(unauthorized('Sign in.'))
                  : next(),
            ],
          },
          () => [proxy('/', { target: target.url })],
        ),
        r.get('/report', {
          handler: (context) =>
            forward(context, `${target.url}/report`, {
              headers: { authorization: 'Bearer service' },
            }),
        }),
      ]),
      transport,
    );

    const refused = await fetch(`${url}/private/data`);
    const report = await fetch(`${url}/report`);

    expect(refused.status).toBe(401);
    expect(await report.text()).toBe('Bearer service');
    expect(target.seen).toHaveLength(1);
  });
});
