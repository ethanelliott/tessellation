import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest';
import { z } from 'zod';

import {
  createApplication,
  defineConfig,
  defineHttpClient,
  FETCH,
  type FinishedSpan,
  HttpClient,
  HttpClientError,
  type HttpClientOptions,
  Injector,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfig,
  provideConfigOptions,
  provideConfigValues,
  provideHttpClient,
  provideMetrics,
  provideTracing,
  runInInjectionContext,
  settings,
  Tracer,
} from '../../index.js';

type Handler = (
  request: IncomingMessage & { body: string },
  response: ServerResponse,
) => void;

interface Upstream {
  url: string;
  requests: (IncomingMessage & { body: string })[];
  respond: (...handlers: Handler[]) => void;
  close: () => Promise<void>;
}

async function upstream(): Promise<Upstream> {
  const requests: (IncomingMessage & { body: string })[] = [];
  const handlers: Handler[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      const received = Object.assign(request, { body });
      requests.push(received);
      const handler = handlers.length > 1 ? handlers.shift() : handlers[0];
      if (handler === undefined) {
        response.end();
      } else {
        handler(received, response);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    respond: (...next) => handlers.splice(0, handlers.length, ...next),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function json(status: number, body: unknown, headers = {}): Handler {
  return (_, response) => {
    response.writeHead(status, {
      'content-type': 'application/json',
      ...headers,
    });
    response.end(JSON.stringify(body));
  };
}

function setup(): {
  injector: Injector;
  spans: FinishedSpan[];
  logs: LogRecord[];
  client: (options?: HttpClientOptions) => HttpClient;
} {
  const spans: FinishedSpan[] = [];
  const logs: LogRecord[] = [];
  const injector = Injector.create({
    providers: [
      provideConfigValues({ metrics: { processMetrics: false } }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      provideMetrics(),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
  return {
    injector,
    spans,
    logs,
    client: (options = {}) =>
      runInInjectionContext(
        injector,
        () =>
          new HttpClient({
            baseUrl: server.url,
            retryDelay: 1,
            name: 'test',
            ...options,
          }),
      ),
  };
}

let server: Upstream;

beforeEach(async () => {
  server = await upstream();
});

afterEach(async () => {
  await server.close();
});

describe('HttpClient', () => {
  it('sends JSON, a query and headers, and reads JSON', async () => {
    server.respond(json(201, { id: 7 }));
    const { client } = setup();

    const created = await client({
      baseUrl: `${server.url}/v1`,
      headers: { 'x-api-key': 'secret' },
    }).post<{ id: number }>('/items', {
      json: { name: 'Lamp' },
      query: { tag: ['a', 'b'], page: 2, missing: undefined },
    });

    expect(created).toEqual({ id: 7 });
    const [request] = server.requests;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/items?tag=a&tag=b&page=2');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers.accept).toBe('application/json');
    expect(request.headers['x-api-key']).toBe('secret');
    expect(JSON.parse(request.body)).toEqual({ name: 'Lamp' });
  });

  it('validates the body with a schema', async () => {
    server.respond(json(200, { id: 'not a number' }));
    const { client } = setup();
    const Item = z.object({ id: z.number() });

    const error = await client()
      .get('/item', { schema: Item })
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(HttpClientError);
    expect(error).toMatchObject({
      kind: 'invalid_response',
      retryable: false,
      message: expect.stringMatching(
        /^test: GET http:\/\/127\.0\.0\.1:\d+\/item answered with an unexpected body at id: /,
      ) as unknown,
    });
    expect(server.requests).toHaveLength(1);

    server.respond(json(200, { id: 1, extra: true }));
    const item: { id: number } = await client().get('/item', { schema: Item });
    expect(item).toEqual({ id: 1 });
  });

  it('answers undefined for an empty body', async () => {
    server.respond((_, response) => {
      response.writeHead(204).end();
    });
    const { client } = setup();

    await expect(client().delete('/item')).resolves.toBeUndefined();
  });

  it('retries idempotent requests on 5xx, then says what failed', async () => {
    server.respond(json(503, { title: 'busy' }));
    const { client, logs, spans } = setup();

    const error = await client({ retries: 2 })
      .get('/flaky?token=secret')
      .catch((error: unknown) => error);

    expect(server.requests).toHaveLength(3);
    expect(error).toMatchObject({
      kind: 'status',
      status: 503,
      body: '{"title":"busy"}',
      method: 'GET',
      url: `${server.url}/flaky`,
    });
    expect((error as Error).message).toBe(
      `test: GET ${server.url}/flaky answered 503 Service Unavailable.`,
    );
    expect(
      logs.filter((log) => log.message === 'Retrying request'),
    ).toHaveLength(2);
    expect(
      spans.map((span) => span.attributes['http.request.resend_count']),
    ).toEqual([undefined, 1, 2]);
  });

  it('succeeds after a retry', async () => {
    server.respond(json(502, {}), json(200, { ok: true }));
    const { client } = setup();

    await expect(client().get('/flaky')).resolves.toEqual({ ok: true });
    expect(server.requests).toHaveLength(2);
  });

  it('does not retry a POST, unless it is idempotent', async () => {
    server.respond(json(500, {}));
    const { client } = setup();

    await expect(client().post('/orders', { json: {} })).rejects.toThrow(
      'answered 500',
    );
    expect(server.requests).toHaveLength(1);

    await expect(
      client().post('/orders', { json: {}, idempotent: true }),
    ).rejects.toThrow('answered 500');
    expect(server.requests).toHaveLength(4);
  });

  it('does not retry a 4xx other than 408 and 429', async () => {
    server.respond(json(404, {}));
    const { client } = setup();

    await expect(client().get('/missing')).rejects.toMatchObject({
      status: 404,
      retryable: false,
    });
    expect(server.requests).toHaveLength(1);
  });

  it('waits as long as Retry-After asks, within maxRetryDelay', async () => {
    server.respond(
      json(429, {}, { 'retry-after': '0' }),
      json(200, { ok: true }),
    );
    const { client } = setup();

    await expect(client().get('/limited')).resolves.toEqual({ ok: true });

    server.respond(json(429, {}, { 'retry-after': '120' }));
    await expect(client().get('/limited')).rejects.toMatchObject({
      status: 429,
      retryAfter: 120_000,
    });
    expect(server.requests).toHaveLength(3);
  });

  it('waits for rateLimitDelay after a 429 without Retry-After', async () => {
    server.respond(
      json(429, {}),
      json(503, {}),
      json(429, {}, { 'retry-after': '0' }),
      json(200, { ok: true }),
    );
    const { client, logs } = setup();

    await expect(
      client({ retries: 3, maxRetryDelay: 5, rateLimitDelay: 80 }).get(
        '/limited',
      ),
    ).resolves.toEqual({ ok: true });

    const delays = logs
      .filter(({ message }) => message === 'Retrying request')
      .map(({ fields }) => fields['delayMs']);
    expect(delays).toEqual([80, expect.any(Number), 0]);
    expect(delays[1]).toBeLessThanOrEqual(5);
  });

  it('times out each attempt', async () => {
    server.respond(() => undefined);
    const { client } = setup();

    const error = await client({ timeout: 50, retries: 1 })
      .get('/slow')
      .catch((error: unknown) => error);

    expect(error).toMatchObject({ kind: 'timeout', retryable: true });
    expect((error as Error).message).toBe(
      `test: GET ${server.url}/slow timed out after 50ms.`,
    );
    expect(server.requests).toHaveLength(2);
  });

  it('reports a request that got no response', async () => {
    const { client } = setup();
    await server.close();

    await expect(client({ retries: 0 }).get('/down')).rejects.toMatchObject({
      kind: 'network',
      message: expect.stringContaining('ECONNREFUSED') as unknown,
    });
  });

  it('rejects with the reason of a caller abort, without retrying', async () => {
    const { client } = setup();
    const controller = new AbortController();
    const reason = new Error('the user went away');
    server.respond(() => {
      controller.abort(reason);
    });

    const pending = client().get('/slow', { signal: controller.signal });

    await expect(pending).rejects.toBe(reason);
    expect(server.requests).toHaveLength(1);
  });

  it('stops waiting to retry when the caller aborts', async () => {
    const { client } = setup();
    const controller = new AbortController();
    const reason = new Error('the user went away');
    const unavailable = json(503, {});
    server.respond((request, response) => {
      response.on('finish', () => {
        setTimeout(() => {
          controller.abort(reason);
        }, 20);
      });
      unavailable(request, response);
    });
    const started = performance.now();

    const pending = client({ retryDelay: '1m', maxRetryDelay: '1m' }).get(
      '/unavailable',
      { signal: controller.signal },
    );

    await expect(pending).rejects.toBe(reason);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(server.requests).toHaveLength(1);
  });

  it('does not retry a request whose signal is already aborted', async () => {
    const { client } = setup();
    const reason = new Error('cancelled before it started');

    await expect(
      client().get('/never', { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(server.requests).toHaveLength(0);
  });

  it('streams a response body past the timeout', async () => {
    server.respond((_, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: 1\n\n');
      setTimeout(() => response.end('data: 2\n\n'), 100);
    });
    const { client } = setup();

    const response = await client({ timeout: 50 }).request('/events');

    expect(await response.text()).toBe('data: 1\n\ndata: 2\n\n');
  });

  it('returns error responses from request() with throwOnError: false', async () => {
    server.respond(json(404, { title: 'Not Found' }));
    const { client } = setup();

    const response = await client().request('/missing', {
      throwOnError: false,
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ title: 'Not Found' });
  });

  it('continues the trace and records a client span', async () => {
    server.respond(json(200, {}));
    const { client, injector, spans } = setup();

    await injector.get(Tracer).span('handler', () => client().get('/traced'));

    const [clientSpan, handler] = spans as [FinishedSpan, FinishedSpan];
    expect(clientSpan).toMatchObject({
      name: 'HTTP GET',
      kind: 'client',
      parentSpanId: handler.spanId,
      attributes: {
        'http.request.method': 'GET',
        'http.response.status_code': 200,
        'server.address': '127.0.0.1',
        'url.full': `${server.url}/traced`,
      },
    });
    expect(server.requests[0]?.headers['traceparent']).toBe(
      `00-${clientSpan.traceId}-${clientSpan.spanId}-01`,
    );
  });

  it('records request durations', async () => {
    server.respond(json(404, {}));
    const { client, injector } = setup();

    await expect(client({ retries: 0 }).get('/missing')).rejects.toThrow(
      'answered 404',
    );

    expect(await injector.get(MetricsRegistry).render()).toContain(
      'http_client_request_duration_seconds_count{client="test",method="GET",status="404"} 1',
    );
  });

  it('sends headers from a function on every attempt', async () => {
    server.respond(json(200, {}));
    const { client } = setup();
    let token = 0;

    const tokens = client({
      headers: () => ({ authorization: `Bearer ${++token}` }),
    });
    await tokens.get('/me');
    await tokens.get('/me', { headers: { authorization: undefined } });

    expect(
      server.requests.map((request) => request.headers.authorization),
    ).toEqual(['Bearer 1', undefined]);
  });

  it('sends its headers only to the origin of its baseUrl', async () => {
    const other = await upstream();
    const client = setup().client({
      headers: () => ({ authorization: 'Bearer secret' }),
    });

    await client.get(`${server.url}/same`);
    await client.get(`${other.url}/other`, { headers: { 'x-own': '1' } });
    await other.close();

    expect(server.requests[0]?.headers.authorization).toBe('Bearer secret');
    expect(other.requests[0]?.headers.authorization).toBeUndefined();
    expect(other.requests[0]?.headers['x-own']).toBe('1');
  });

  it('keeps its headers from another origin that a redirect leads to', async () => {
    const other = await upstream();
    onTestFinished(() => other.close());
    server.respond((request, response) => {
      const to = request.url === '/away' ? `${other.url}/there` : '/there';
      response.writeHead(request.url === '/there' ? 204 : 302, {
        location: to,
      });
      response.end();
    });
    const { client } = setup();
    const api = client({ headers: { 'x-api-key': 'secret' } });
    const headers = { authorization: 'Bearer secret', 'x-page': '1' };

    await api.get('/near', { headers });
    await api.get('/away', { headers });

    expect(server.requests[1].headers).toMatchObject({
      'x-api-key': 'secret',
      ...headers,
    });
    expect(other.requests[0].headers['x-page']).toBe('1');
    expect(other.requests[0].headers).not.toHaveProperty('x-api-key');
    expect(other.requests[0].headers).not.toHaveProperty('authorization');
  });

  it.each([
    [301, 'GET', ''],
    [302, 'GET', ''],
    [303, 'GET', ''],
    [307, 'POST', '{"id":1}'],
    [308, 'POST', '{"id":1}'],
  ])('follows a %i after a POST with a %s', async (status, method, body) => {
    server.respond(
      (_, response) => {
        response.writeHead(status, { location: '/there' }).end();
      },
      json(200, { ok: true }),
    );

    const answer = await setup()
      .client()
      .post('/', { json: { id: 1 } });

    expect(answer).toEqual({ ok: true });
    expect(server.requests[1]).toMatchObject({ method, body, url: '/there' });
  });

  it('does not follow a redirect out of HTTP', async () => {
    server.respond((_, response) => {
      response.writeHead(302, { location: 'data:text/plain,made-up' }).end();
    });

    await expect(setup().client({ retries: 0 }).get('/')).rejects.toMatchObject(
      { kind: 'network' },
    );
  });

  it('gives up on redirects that never end', async () => {
    server.respond((_, response) => {
      response.writeHead(302, { location: '/' }).end();
    });

    await expect(setup().client({ retries: 0 }).get('/')).rejects.toMatchObject(
      {
        kind: 'network',
        cause: { message: expect.stringContaining('too often') as unknown },
      },
    );
    expect(server.requests).toHaveLength(21);
  });

  it('throws what a headers function throws, without retrying', async () => {
    let calls = 0;
    const client = setup().client({
      headers: () => {
        calls += 1;
        throw new TypeError('no token');
      },
    });

    await expect(client.get('/')).rejects.toThrow(new TypeError('no token'));
    expect(calls).toBe(1);
  });

  it('accepts timeouts longer than a timer can wait', async () => {
    const client = setup().client({ timeout: '30d' });

    await expect(client.get('/')).resolves.toBeUndefined();
  });

  it('refuses a relative path without a baseUrl, and json with a body', async () => {
    const { client } = setup();

    await expect(client({ baseUrl: undefined }).get('/x')).rejects.toThrow(
      'has no baseUrl to resolve "/x" against',
    );
    await expect(
      client().post('/x', { json: {}, body: 'text' }),
    ).rejects.toThrow('give a request json or body, not both');
  });
});

describe('circuit breaker', () => {
  const breaker = { failures: 3, resetAfter: 100 };

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function failures(client: HttpClient, times: number): Promise<void> {
    for (let index = 0; index < times; index += 1) {
      await expect(client.get('/flaky')).rejects.toBeInstanceOf(
        HttpClientError,
      );
    }
  }

  it('opens after failures in a row and fails fast, without sending', async () => {
    server.respond(json(503, {}));
    const { client, injector, logs } = setup();
    const flaky = client({ retries: 0, circuitBreaker: breaker });

    await failures(flaky, 3);
    const error = await flaky.get('/flaky').catch((error: unknown) => error);

    expect(server.requests).toHaveLength(3);
    expect(error).toBeInstanceOf(HttpClientError);
    expect(error).toMatchObject({ kind: 'circuit_open', retryable: false });
    expect((error as HttpClientError).retryAfter).toBeGreaterThan(0);
    expect((error as Error).message).toBe(
      `test: GET ${server.url}/flaky was not sent: the circuit is open for another 1s.`,
    );
    expect(logs.find((log) => log.message === 'Circuit opened')).toMatchObject({
      level: 'warn',
      fields: {
        client: 'test',
        reason: '3 failures in a row',
        resetAfterMs: 100,
      },
    });
    expect(await injector.get(MetricsRegistry).render()).toContain(
      'http_client_circuit_open{client="test"} 1',
    );
  });

  it('lets one probe through after resetAfter, and closes when it succeeds', async () => {
    server.respond(json(503, {}));
    const { client, injector, logs } = setup();
    const flaky = client({ retries: 0, circuitBreaker: breaker });
    await failures(flaky, 3);
    await wait(120);
    server.respond((request, response) => {
      setTimeout(() => json(200, { ok: true })(request, response), 50);
    });

    const probe = flaky.get('/flaky');
    await expect(flaky.get('/flaky')).rejects.toThrow(
      'the circuit is open while a probe request is out.',
    );
    await expect(probe).resolves.toEqual({ ok: true });
    await expect(flaky.get('/flaky')).resolves.toEqual({ ok: true });

    expect(server.requests).toHaveLength(5);
    expect(logs.some((log) => log.message === 'Circuit closed')).toBe(true);
    expect(await injector.get(MetricsRegistry).render()).toContain(
      'http_client_circuit_open{client="test"} 0',
    );
  });

  it('opens again when the probe fails', async () => {
    server.respond(json(503, {}));
    const { client, logs } = setup();
    const flaky = client({ retries: 0, circuitBreaker: breaker });
    await failures(flaky, 3);
    await wait(120);

    await expect(flaky.get('/flaky')).rejects.toMatchObject({
      kind: 'status',
      status: 503,
    });
    await expect(flaky.get('/flaky')).rejects.toMatchObject({
      kind: 'circuit_open',
    });
    expect(server.requests).toHaveLength(4);
    expect(
      logs.filter((log) => log.message === 'Circuit opened').at(-1)?.fields[
        'reason'
      ],
    ).toBe('the probe failed');
  });

  it('counts timeouts and network errors, but not answers below 500', async () => {
    server.respond(
      json(503, {}),
      json(503, {}),
      json(404, {}),
      json(503, {}),
      json(503, {}),
      json(200, {}),
    );
    const { client } = setup();
    const flaky = client({ retries: 0, circuitBreaker: breaker });

    await failures(flaky, 5);
    await expect(flaky.get('/flaky')).resolves.toEqual({});
    expect(server.requests).toHaveLength(6);

    const timing = client({
      retries: 0,
      timeout: 20,
      circuitBreaker: { failures: 1, resetAfter: 1000 },
    });
    server.respond(() => undefined);
    await expect(timing.get('/slow')).rejects.toMatchObject({
      kind: 'timeout',
    });
    await expect(timing.get('/slow')).rejects.toMatchObject({
      kind: 'circuit_open',
    });

    const unreachable = client({
      baseUrl: 'http://127.0.0.1:1',
      retries: 0,
      circuitBreaker: { failures: 1, resetAfter: 1000 },
    });
    await expect(unreachable.get('/')).rejects.toMatchObject({
      kind: 'network',
    });
    await expect(unreachable.get('/')).rejects.toMatchObject({
      kind: 'circuit_open',
    });
  });

  it('does not count a caller abort', async () => {
    server.respond(() => undefined);
    const { client } = setup();
    const flaky = client({
      retries: 0,
      circuitBreaker: { failures: 1, resetAfter: 1000 },
    });

    await expect(
      flaky.get('/slow', { signal: AbortSignal.timeout(20) }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    server.respond(json(200, { ok: true }));
    await expect(flaky.get('/slow')).resolves.toEqual({ ok: true });
  });

  it('stops retrying once the circuit opens, and throws what failed', async () => {
    server.respond(json(503, {}));
    const { client } = setup();

    const error = await client({
      retries: 5,
      circuitBreaker: { failures: 2, resetAfter: 1000 },
    })
      .get('/flaky')
      .catch((error: unknown) => error);

    expect(server.requests).toHaveLength(2);
    expect(error).toMatchObject({ kind: 'status', status: 503 });
  });

  it('counts 5xx responses that request() returns with throwOnError: false', async () => {
    server.respond(json(500, {}));
    const { client } = setup();
    const flaky = client({
      retries: 0,
      circuitBreaker: { failures: 1, resetAfter: 1000 },
    });

    const response = await flaky.request('/flaky', { throwOnError: false });
    expect(response.status).toBe(500);
    await expect(
      flaky.request('/flaky', { throwOnError: false }),
    ).rejects.toMatchObject({ kind: 'circuit_open' });
  });

  it('refuses failures below 1', () => {
    const { client } = setup();
    expect(() => client({ circuitBreaker: { failures: 0 } })).toThrow(
      'HttpClient "test" needs circuitBreaker.failures of 1 or more, not 0.',
    );
  });
});

describe('defineHttpClient', () => {
  it('takes its settings from httpClients in the configuration', async () => {
    server.respond(json(200, { ok: true }));
    const Weather = defineHttpClient('weather');
    const app = createApplication({
      providers: [
        provideHttpClient(Weather, {
          baseUrl: 'http://unused.invalid',
          headers: { 'X-Key': 'from code', 'x-other': 'kept' },
        }),
        provideConfigValues({
          httpClients: {
            weather: {
              baseUrl: server.url,
              headers: { 'x-key': 'configured' },
            },
          },
        }),
      ],
    });
    await app.start();

    await expect(app.injector.get(Weather).get('/today')).resolves.toEqual({
      ok: true,
    });
    expect(server.requests[0]?.headers).toMatchObject({
      'x-key': 'configured',
      'x-other': 'kept',
    });
    expect(app.injector.get(Weather).name).toBe('weather');
    await app.stop();
  });

  it('turns the circuit breaker on or off from the configuration', async () => {
    server.respond(json(503, {}));
    const Flaky = defineHttpClient('flaky');
    const Steady = defineHttpClient('steady');
    const app = createApplication({
      providers: [
        provideHttpClient(Flaky, { retries: 0 }),
        provideHttpClient(Steady, {
          retries: 0,
          circuitBreaker: { failures: 1 },
        }),
        provideConfigValues({
          httpClients: {
            flaky: { baseUrl: server.url, circuitBreaker: { failures: 1 } },
            steady: { baseUrl: server.url, circuitBreaker: { enabled: false } },
          },
        }),
      ],
    });
    await app.start();

    const flaky = app.injector.get(Flaky);
    await expect(flaky.get('/')).rejects.toMatchObject({ kind: 'status' });
    await expect(flaky.get('/')).rejects.toMatchObject({
      kind: 'circuit_open',
    });
    const steady = app.injector.get(Steady);
    await expect(steady.get('/')).rejects.toMatchObject({ kind: 'status' });
    await expect(steady.get('/')).rejects.toMatchObject({ kind: 'status' });
    await app.stop();
  });

  it('reports invalid settings at startup', async () => {
    const app = createApplication({
      providers: [
        provideHttpClient(defineHttpClient('weather')),
        provideConfigValues({
          httpClients: { weather: { baseUrl: 'ftp://x', retries: 'many' } },
        }),
      ],
    });

    await expect(app.start()).rejects.toThrow(
      /httpClients\.weather\.baseUrl[\s\S]*httpClients\.weather\.retries/,
    );
  });

  it('resolves placeholders in the options given in code', async () => {
    server.respond(json(200, { ok: true }));
    const Upstream = defineConfig('upstream', { url: settings.string() });
    const Weather = defineHttpClient('weather');
    const app = createApplication({
      providers: [
        provideConfigOptions({
          directory: null,
          env: { WEATHER_KEY: 'secret' },
        }),
        provideConfig(Upstream, { url: server.url }),
        provideHttpClient(Weather, {
          baseUrl: '${upstream.url}',
          headers: { 'X-Key': '${env:WEATHER_KEY}' },
        }),
      ],
    });
    await app.start();

    await app.injector.get(Weather).get('/today');
    expect(server.requests[0]).toMatchObject({
      url: '/today',
      headers: { 'x-key': 'secret' },
    });
    await app.stop();
  });

  it('validates the options given in code at startup', async () => {
    const app = createApplication({
      providers: [
        provideHttpClient(defineHttpClient('weather'), {
          baseUrl: 'weather.example',
          retries: -1,
          circuitBreaker: { failures: 0 },
        }),
      ],
    });

    await expect(app.start()).rejects.toThrow(
      /weather\.baseUrl[\s\S]*weather\.retries[\s\S]*weather\.circuitBreaker\.failures/,
    );
  });

  it('keeps options that only code can give', async () => {
    const calls: Headers[] = [];
    const start = async (
      weather: Record<string, unknown>,
    ): Promise<HttpClient> => {
      const Weather = defineHttpClient('weather');
      const app = createApplication({
        providers: [
          provideHttpClient(Weather, {
            baseUrl: 'http://weather.invalid',
            timeout: Infinity,
            retries: 0,
            headers: () => ({ 'X-Key': 'from code', 'x-other': 'kept' }),
            fetch: async (_input, init) => {
              calls.push(new Headers(init?.headers));
              await delay(50, undefined, {
                signal: init?.signal ?? undefined,
              });
              return Response.json({ ok: true });
            },
          }),
          provideConfigValues({ httpClients: { weather } }),
        ],
      });
      await app.start();
      return app.injector.get(Weather);
    };

    const client = await start({ headers: { 'x-key': 'configured' } });
    await expect(client.get('/')).resolves.toEqual({ ok: true });
    expect(calls[0].get('x-key')).toBe('configured');
    expect(calls[0].get('x-other')).toBe('kept');

    const limited = await start({ timeout: '5ms' });
    await expect(limited.get('/')).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('uses the provided FETCH, to fake upstream services', async () => {
    const Weather = defineHttpClient('weather');
    const injector = Injector.create({
      providers: [
        provideHttpClient(Weather, { baseUrl: 'http://weather.invalid' }),
        provide(FETCH, {
          useValue: async (input) =>
            Promise.resolve(
              Response.json({
                url: input instanceof URL ? input.href : 'not a URL',
              }),
            ),
        }),
      ],
    });

    await expect(injector.get(Weather).get('/today')).resolves.toEqual({
      url: 'http://weather.invalid/today',
    });
  });

  it('says to provide a client that is injected without a provider', () => {
    const Weather = defineHttpClient('weather');

    expect(() => Injector.create().get(Weather)).toThrow(
      'List provideHttpClient() for "weather" in providers.',
    );
  });

  it('refuses an invalid name', () => {
    expect(() => defineHttpClient('my client')).toThrow(
      'Invalid HTTP client name "my client"',
    );
  });
});
