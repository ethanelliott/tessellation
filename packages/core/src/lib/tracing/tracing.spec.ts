import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  type FinishedSpan,
  Injector,
  LOG_SINK,
  Logger,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideTracing,
  traceHeaders,
  Tracer,
  untraced,
} from '../../index.js';
import {
  formatTraceparent,
  OtlpExporter,
  parseTraceparent,
} from '../../integration.js';

function setup(sampleRate = 1): {
  tracer: Tracer;
  spans: FinishedSpan[];
  logs: LogRecord[];
  injector: Injector;
} {
  const spans: FinishedSpan[] = [];
  const logs: LogRecord[] = [];
  const injector = Injector.create({
    providers: [
      provideConfigValues({ tracing: { sampleRate } }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
  return { tracer: injector.get(Tracer), spans, logs, injector };
}

describe('Tracer', () => {
  it('creates nested spans in one trace, across awaits', async () => {
    const { tracer, spans } = setup();

    await tracer.span('outer', async (outer) => {
      outer.setAttribute('step', 1);
      await tracer.span('inner', async () => {
        await Promise.resolve();
      });
    });

    const [inner, outer] = spans as [FinishedSpan, FinishedSpan];
    expect(spans.map((span) => span.name)).toEqual(['inner', 'outer']);
    expect(inner.traceId).toBe(outer.traceId);
    expect(inner.parentSpanId).toBe(outer.spanId);
    expect(outer.parentSpanId).toBeUndefined();
    expect(outer.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(outer.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(outer.attributes).toEqual({ step: 1 });
    expect(outer.endTime).toBeGreaterThanOrEqual(outer.startTime);
  });

  it('marks failed spans and rethrows', async () => {
    const { tracer, spans } = setup();

    expect(() =>
      tracer.span('sync', () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    await expect(
      tracer.span('async', async () => Promise.reject(new Error('later'))),
    ).rejects.toThrow('later');

    expect(
      spans.map((span) => [span.name, span.status, span.statusMessage]),
    ).toEqual([
      ['sync', 'error', 'boom'],
      ['async', 'error', 'later'],
    ]);
  });

  it('continues a remote trace and propagates it', () => {
    const { tracer, spans } = setup();
    const parent = parseTraceparent(
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    );

    const headers = tracer.span('handle', () => traceHeaders(), {
      kind: 'server',
      parent,
    });

    expect(spans[0]).toMatchObject({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentSpanId: '00f067aa0ba902b7',
      kind: 'server',
    });
    expect(headers['traceparent']).toBe(formatTraceparent(spans[0]));
  });

  it('adds trace ids to logs', () => {
    const { tracer, logs, injector } = setup();

    tracer.span('work', () => injector.get(Logger).info('inside'));

    expect(logs[0]?.fields).toMatchObject({
      traceId: expect.any(String),
      spanId: expect.any(String),
    });
  });

  it('does not export unsampled traces', () => {
    const { tracer, spans } = setup(0);

    const id = tracer.span('quiet', (span) => span.traceId);

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(spans).toEqual([]);
  });

  it('runs functions without spans when tracing is off', () => {
    const tracer = Injector.create().get(Tracer);

    expect(tracer.enabled).toBe(false);
    expect(tracer.span('x', (span) => span.sampled)).toBe(false);
  });
});

describe('traceparent', () => {
  it('parses valid headers and rejects invalid ones', () => {
    expect(
      parseTraceparent(
        '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00',
      ),
    ).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      sampled: false,
    });
    expect(parseTraceparent(undefined)).toBeUndefined();
    expect(
      parseTraceparent(
        '01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      ),
    ).toBeUndefined();
    expect(
      parseTraceparent(
        '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      ),
    ).toBeUndefined();
    expect(parseTraceparent('00-xyz-00f067aa0ba902b7-01')).toBeUndefined();
  });
});

describe('OtlpExporter', () => {
  it('sends batches of spans in the OTLP/JSON format', async () => {
    const received: unknown[] = [];
    const collector = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        received.push({
          headers: request.headers,
          body: JSON.parse(body) as unknown,
        });
        response.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) =>
      collector.listen(0, '127.0.0.1', resolve),
    );
    const url = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/v1/traces`;
    const exporter = new OtlpExporter({
      url,
      resource: { 'service.name': 'orders' },
      headers: { 'x-key': 'k' },
    });

    exporter.export({
      name: 'GET /orders/:id',
      kind: 'server',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      parentSpanId: undefined,
      sampled: true,
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_000_012.5,
      attributes: {
        'http.route': '/orders/:id',
        'http.response.status_code': 200,
        ok: true,
        ratio: 0.5,
      },
      status: 'error',
      statusMessage: 'boom',
    });
    await exporter[Symbol.asyncDispose]();
    collector.close();

    expect(received).toEqual([
      {
        headers: expect.objectContaining({
          'content-type': 'application/json',
          'x-key': 'k',
        }),
        body: {
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: 'service.name', value: { stringValue: 'orders' } },
                ],
              },
              scopeSpans: [
                {
                  scope: { name: 'tessellation' },
                  spans: [
                    {
                      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
                      spanId: '00f067aa0ba902b7',
                      name: 'GET /orders/:id',
                      kind: 2,
                      startTimeUnixNano: '1700000000000000000',
                      endTimeUnixNano: '1700000000012500000',
                      attributes: [
                        {
                          key: 'http.route',
                          value: { stringValue: '/orders/:id' },
                        },
                        {
                          key: 'http.response.status_code',
                          value: { intValue: '200' },
                        },
                        { key: 'ok', value: { boolValue: true } },
                        { key: 'ratio', value: { doubleValue: 0.5 } },
                      ],
                      status: { code: 2, message: 'boom' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);
  });

  it('turns on with provideTracing()', () => {
    const injector = Injector.create({
      providers: [provideConfigValues({ tracing: {} }), provideTracing()],
    });

    expect(injector.get(Tracer).enabled).toBe(true);
    void injector.destroy();
  });
});

describe('Tracer failures', () => {
  it('does not fail traced work when an exporter throws, and logs it once', async () => {
    const logs: LogRecord[] = [];
    const injector = Injector.create({
      providers: [
        provideConfigValues({}),
        provideTracing({
          exporters: [
            {
              export: () => {
                throw new Error('exporter down');
              },
            },
          ],
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
      ],
    });
    const tracer = injector.get(Tracer);

    expect(tracer.span('sync', () => 42)).toBe(42);
    await expect(
      tracer.span('async', () => Promise.resolve('done')),
    ).resolves.toBe('done');
    expect(
      logs.filter((record) =>
        record.message.startsWith('A span exporter failed'),
      ),
    ).toHaveLength(1);
  });

  it('gives each caller its own span when tracing is off', () => {
    const tracer = Injector.create().get(Tracer);
    tracer.span('a', (span) => {
      span.status = 'error';
      span.name = 'changed';
    });
    tracer.span('b', (span) => {
      expect(span.status).toBe('unset');
      expect(span.name).toBe('');
    });
  });

  it('rejects an empty sample rate', () => {
    expect(() => setup('' as unknown as number).tracer).toThrow(
      'Expected a number from 0 to 1.',
    );
  });
});

describe('untraced()', () => {
  it('exports no span made in it, and tells others not to', async () => {
    const { tracer, spans } = setup();

    const headers = await untraced(async () =>
      tracer.span('poll', async () => {
        await Promise.resolve();
        return tracer.span('query', () => traceHeaders());
      }),
    );

    expect(spans).toEqual([]);
    expect(parseTraceparent(headers['traceparent'])?.sampled).toBe(false);
  });

  it('leaves a part out of a trace that is recorded', () => {
    const { tracer, spans } = setup();

    tracer.span('request', (request) => {
      const headers = untraced(() => {
        tracer.span('hidden', () => undefined);
        return traceHeaders();
      });
      expect(headers['traceparent']).toBe(
        `00-${request.traceId}-${request.spanId}-00`,
      );
      tracer.span('shown', () => undefined);
    });

    expect(spans.map(({ name }) => name)).toEqual(['shown', 'request']);
  });

  it('is how the collect hooks of metrics run', async () => {
    const { tracer, spans, injector } = setup();
    const registry = injector.get(MetricsRegistry);
    registry.gauge('users', 'Users.', {
      collect: async (metric) => {
        metric.set(await tracer.span('count', async () => Promise.resolve(3)));
      },
    });

    expect(await registry.render()).toContain('users 3');
    expect(spans).toEqual([]);
  });

  it('returns what the function returns, without tracing too', () => {
    expect(untraced(() => 42)).toBe(42);
    expect(untraced(() => traceHeaders())).toEqual({});
  });
});
