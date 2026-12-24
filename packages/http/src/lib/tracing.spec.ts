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
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  HttpServer,
  notFound,
  provideHttp,
  provideRoutes,
  routes,
} from '../index.js';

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
});
