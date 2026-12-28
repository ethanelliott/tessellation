import {
  type Application,
  createApplication,
  type FinishedSpan,
  inject,
  LOG_SINK,
  Logger,
  type LogRecord,
  provide,
  provideConfigValues,
  provideTracing,
  traceHeaders,
  Tracer,
} from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  HttpServer,
  notFound,
  provideHttp,
  provideRoutes,
  routes,
} from '../index.js';
import type { TestResponse } from '../testing.js';

const apps: Application[] = [];
afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

describe('HTTP tracing', () => {
  it('creates a server span per request, continuing incoming traces', async () => {
    const spans: FinishedSpan[] = [];
    const logs: LogRecord[] = [];
    const tree = routes('/orders', (r) => [
      r.get('/:id', {
        handler: async ({ params }) => {
          const tracer = inject(Tracer);
          const log = inject(Logger);
          const outgoing = await tracer.span('load order', async () =>
            traceHeaders(),
          );
          log.info('loaded');
          return { id: params.id, outgoing };
        },
      }),
      r.get('/missing', {
        handler: () => {
          throw notFound();
        },
      }),
    ]);
    const app = createApplication({
      providers: [
        provideConfigValues({ http: { transport: 'none' } }),
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const server = app.injector.get(HttpServer);

    const response = await server.request({
      path: '/orders/42',
      headers: {
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
    });
    await server.request({ path: '/orders/missing' });
    await expect.poll(() => spans.length).toBe(3);

    const [child, serverSpan, missing] = [
      'load order',
      'GET /orders/:id',
      'GET /orders/missing',
    ].map((name) => spans.find((span) => span.name === name)) as [
      FinishedSpan,
      FinishedSpan,
      FinishedSpan,
    ];
    expect(serverSpan).toMatchObject({
      name: 'GET /orders/:id',
      kind: 'server',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentSpanId: '00f067aa0ba902b7',
      attributes: {
        'http.request.method': 'GET',
        'url.path': '/orders/42',
        'http.route': '/orders/:id',
        'http.response.status_code': 200,
      },
    });
    expect(child).toMatchObject({
      name: 'load order',
      parentSpanId: serverSpan.spanId,
    });
    expect(
      response.json(
        z.object({ outgoing: z.object({ traceparent: z.string() }) }),
      ).outgoing.traceparent,
    ).toBe(`00-${child.traceId}-${child.spanId}-01`);
    expect(
      logs.find((record) => record.message === 'loaded')?.fields,
    ).toMatchObject({
      traceId: serverSpan.traceId,
      spanId: serverSpan.spanId,
    });
    expect(missing).toMatchObject({
      name: 'GET /orders/missing',
      status: 'unset',
    });
    expect(missing.traceId).not.toBe(serverSpan.traceId);
  });

  it('leaves out routes with trace: false, and what their handlers do', async () => {
    const spans: FinishedSpan[] = [];
    const work = (name: string) => async (): Promise<Record<string, string>> =>
      inject(Tracer).span(name, async () => traceHeaders());
    const tree = routes('/', (r) => [
      r.get('/up', { trace: false, handler: work('up') }),
      r.group('/internal', { trace: false }, (inside) => [
        inside.get('/poll', { handler: work('poll') }),
        inside.get('/import', { trace: true, handler: work('import') }),
      ]),
      r.events('/events', {
        trace: false,
        events: { ping: z.string() },
        open: (events) => {
          events.close();
        },
      }),
    ]);
    await using app = await createTestApplication({
      providers: [
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    const server = app.get(HttpServer);

    const up = await server.request({
      path: '/up',
      headers: {
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
    });
    await server.request({ path: '/internal/poll' });
    await server.request({ path: '/events' });
    await server.request({ path: '/internal/import' });

    await expect
      .poll(() => spans.map(({ name }) => name))
      .toEqual(['import', 'GET /internal/import']);
    expect(up.json(z.object({ traceparent: z.string() })).traceparent).toMatch(
      /^00-4bf92f3577b34da6a3ce929d0e0e4736-[\da-f]{16}-00$/,
    );
  });

  it('leaves out requests to the paths in tracing.ignore', async () => {
    const spans: FinishedSpan[] = [];
    const tree = routes('/', (r) => [
      r.get('/internal/poll', {
        trace: true,
        handler: async () => inject(Tracer).span('poll', () => traceHeaders()),
      }),
    ]);
    await using app = await createTestApplication({
      config: { tracing: { ignore: ['/up', '/internal/*'] } },
      providers: [
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    const server = app.get(HttpServer);

    await server.request({ path: '/up' });
    await server.request({ path: '/up?from=monitor' });
    const poll = await server.request({ path: '/internal/poll' });
    await server.request({ path: '/upload' });
    await server.request({ path: '/internal' });

    await expect
      .poll(() => spans.map(({ attributes }) => attributes['url.path']))
      .toEqual(['/upload', '/internal']);
    expect(
      poll.json(z.object({ traceparent: z.string() })).traceparent,
    ).toMatch(/-00$/);
  });

  it('leaves out requests of the clients in tracing.ignoreUserAgents', async () => {
    const spans: FinishedSpan[] = [];
    const tree = routes('/', (r) => [
      r.get('/orders/:id', {
        handler: async () => inject(Tracer).span('query', () => traceHeaders()),
      }),
    ]);
    await using app = await createTestApplication({
      config: {
        tracing: { ignoreUserAgents: ['Blackbox Exporter', 'kube-probe'] },
      },
      providers: [
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    const server = app.get(HttpServer);
    const requestAs = async (
      id: string,
      agent?: string,
    ): Promise<TestResponse> =>
      server.request({
        path: `/orders/${id}`,
        headers: agent === undefined ? {} : { 'user-agent': agent },
      });

    const probe = await requestAs('1', 'Blackbox Exporter/0.27.0');
    await requestAs('2', 'Kube-Probe/1.34');
    await requestAs('3', 'Mozilla/5.0');
    await requestAs('4');

    await expect
      .poll(() =>
        spans
          .filter(({ kind }) => kind === 'server')
          .map(({ attributes }) => attributes['url.path']),
      )
      .toEqual(['/orders/3', '/orders/4']);
    expect(spans.filter(({ name }) => name === 'query')).toHaveLength(2);
    expect(
      probe.json(z.object({ traceparent: z.string() })).traceparent,
    ).toMatch(/-00$/);
  });

  it.each(['', ' '])('refuses to ignore the user agent "%s"', async (agent) => {
    await expect(
      createTestApplication({
        providers: [provideTracing({ ignoreUserAgents: [agent] })],
      }),
    ).rejects.toThrow('a part of a user agent, such as kube-probe');
  });

  it.each(['up', '/up*', '/*/up'])('refuses to ignore %s', async (path) => {
    await expect(
      createTestApplication({
        providers: [provideTracing({ ignore: [path] })],
      }),
    ).rejects.toThrow('a path such as /up or /up/*');
  });
});
