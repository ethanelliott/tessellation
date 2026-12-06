import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createApplication,
  inject,
  LOG_SINK,
  Logger,
  type LogRecord,
  MetricsRegistry,
  onStart,
  provide,
  provideConfigValues,
  provideMetrics,
  provideTracing,
  REDACTED,
  Tracer,
} from '../../index.js';

interface Collector {
  url: string;
  received: Map<string, unknown[]>;
  status: number;
  close: () => Promise<void>;
}

async function collector(): Promise<Collector> {
  const state: Collector = {
    url: '',
    received: new Map(),
    status: 200,
    close: async () => Promise.resolve(),
  };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const path = request.url ?? '';
      state.received.set(path, [
        ...(state.received.get(path) ?? []),
        JSON.parse(body),
      ]);
      response.writeHead(state.status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = async () =>
    new Promise((resolve) => server.close(() => resolve()));
  return state;
}

let otel: Collector;

beforeEach(async () => {
  otel = await collector();
});

afterEach(async () => {
  await otel.close();
});

function logRecords(): Record<string, unknown>[] {
  return (otel.received.get('/v1/logs') ?? []).flatMap((payload) =>
    (
      payload as {
        resourceLogs: {
          scopeLogs: {
            scope: { name: string };
            logRecords: Record<string, unknown>[];
          }[];
        }[];
      }
    ).resourceLogs.flatMap((resource) =>
      resource.scopeLogs.flatMap((scope) =>
        scope.logRecords.map((record) => ({
          ...record,
          scope: scope.scope.name,
        })),
      ),
    ),
  );
}

function attribute(record: Record<string, unknown>, key: string): unknown {
  const attributes = record['attributes'] as {
    key: string;
    value: Record<string, unknown>;
  }[];
  const found = attributes.find((entry) => entry.key === key);
  return found === undefined ? undefined : Object.values(found.value)[0];
}

describe('logging.otlp', () => {
  it('exports records at or above its level, with trace ids, still writing them to the sink', async () => {
    const written: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          logging: {
            otlp: {
              url: `${otel.url}/v1/logs`,
              level: 'warn',
              serviceName: 'orders',
            },
          },
          tracing: {},
        }),
        provideTracing(),
        provide(LOG_SINK, {
          useValue: { write: (record) => written.push(record) },
        }),
        onStart(() => {
          const log = inject(Logger).child('payments');
          log.info('Charged', { amount: 5 });
          inject(Tracer).span('charge', () => {
            log.error('Card declined', new TypeError('declined'));
          });
          log.warn('Retrying', { attempt: 2, card: { last4: '4242' } });
        }),
      ],
    });

    await app.start();
    await app.stop();

    expect(written.map((record) => record.message)).toEqual(
      expect.arrayContaining(['Charged', 'Card declined', 'Retrying']),
    );
    const [declined = {}, retrying = {}] = logRecords();
    expect(logRecords()).toHaveLength(2);
    expect(declined).toMatchObject({
      scope: 'payments',
      severityNumber: 17,
      severityText: 'ERROR',
      body: { stringValue: 'Card declined' },
      traceId: expect.stringMatching(/^[\da-f]{32}$/) as unknown,
      spanId: expect.stringMatching(/^[\da-f]{16}$/) as unknown,
    });
    expect(attribute(declined, 'exception.type')).toBe('TypeError');
    expect(attribute(declined, 'exception.message')).toBe('declined');
    expect(attribute(declined, 'traceId')).toBeUndefined();
    expect(retrying).toMatchObject({ severityNumber: 13 });
    expect(attribute(retrying, 'attempt')).toBe('2');
    expect(attribute(retrying, 'card')).toBe('{"last4":"4242"}');

    const payload = otel.received.get('/v1/logs')?.[0] as {
      resourceLogs: { resource: unknown }[];
    };
    expect(payload.resourceLogs[0]?.resource).toEqual({
      attributes: [{ key: 'service.name', value: { stringValue: 'orders' } }],
    });
  });

  it('sends redacted fields only', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          logging: { otlp: { url: `${otel.url}/v1/logs` } },
        }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        onStart(() => {
          inject(Logger).info('Signed in', { password: 'hunter2' });
        }),
      ],
    });

    await app.start();
    await app.stop();

    const record = logRecords().find(
      (entry) =>
        (entry['body'] as { stringValue: string }).stringValue === 'Signed in',
    );
    expect(attribute(record ?? {}, 'password')).toBe(REDACTED);
  });

  it('logs a failed export to the sink, without exporting that too', async () => {
    otel.status = 503;
    const written: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          logging: { otlp: { url: `${otel.url}/v1/logs` } },
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => written.push(record) },
        }),
        onStart(() => {
          inject(Logger).info('Hello');
        }),
      ],
    });

    await app.start();
    await app.stop();

    expect(
      written.find(
        (record) => record.message === 'Could not export log records',
      ),
    ).toMatchObject({
      level: 'warn',
      message: 'Could not export log records',
      fields: { reason: 'the collector answered 503' },
    });
    expect(otel.received.get('/v1/logs')?.length).toBeGreaterThanOrEqual(1);
    expect(
      logRecords().some(
        (record) =>
          (record['body'] as { stringValue: string }).stringValue ===
          'Could not export log records',
      ),
    ).toBe(false);
  });

  it('is off without a url', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ logging: { otlp: { url: '' } } }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        onStart(() => {
          inject(Logger).warn('Not exported');
        }),
      ],
    });

    await app.start();
    await app.stop();

    expect(otel.received.size).toBe(0);
  });
});

describe('metrics.otlp', () => {
  it('pushes counters, gauges and histograms on shutdown', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          metrics: {
            processMetrics: false,
            defaultLabels: { region: 'home' },
            otlp: { url: `${otel.url}/v1/metrics`, serviceName: 'orders' },
          },
        }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        provideMetrics(),
        onStart(() => {
          const metrics = inject(MetricsRegistry);
          metrics.counter('orders_total', 'Orders.', { labels: ['kind'] }).inc({
            kind: 'web',
          });
          metrics.gauge('queue_length', 'Waiting.').set(3);
          metrics
            .histogram('charge_seconds', 'Charges.', { buckets: [0.1, 1] })
            .observe(0.5);
        }),
      ],
    });

    await app.start();
    await app.stop();

    const [payload] = otel.received.get('/v1/metrics') ?? [];
    const { resourceMetrics } = payload as {
      resourceMetrics: {
        resource: unknown;
        scopeMetrics: { metrics: Record<string, unknown>[] }[];
      }[];
    };
    const metrics = resourceMetrics[0]?.scopeMetrics[0]?.metrics ?? [];
    const byName = new Map(metrics.map((metric) => [metric['name'], metric]));

    expect(byName.get('orders_total')).toMatchObject({
      description: 'Orders.',
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: [
          {
            asDouble: 1,
            attributes: [
              { key: 'region', value: { stringValue: 'home' } },
              { key: 'kind', value: { stringValue: 'web' } },
            ],
          },
        ],
      },
    });
    expect(byName.get('queue_length')).toMatchObject({
      gauge: { dataPoints: [{ asDouble: 3 }] },
    });
    expect(byName.get('charge_seconds')).toMatchObject({
      histogram: {
        aggregationTemporality: 2,
        dataPoints: [
          {
            count: '1',
            sum: 0.5,
            bucketCounts: ['0', '1', '0'],
            explicitBounds: [0.1, 1],
          },
        ],
      },
    });
    expect(resourceMetrics[0]?.resource).toEqual({
      attributes: [{ key: 'service.name', value: { stringValue: 'orders' } }],
    });
  });

  it('pushes on its interval', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          metrics: {
            processMetrics: false,
            otlp: { url: `${otel.url}/v1/metrics`, interval: '20ms' },
          },
        }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        provideMetrics(),
      ],
    });

    await app.start();
    await expect
      .poll(() => otel.received.get('/v1/metrics')?.length ?? 0)
      .toBeGreaterThanOrEqual(2);
    await app.stop();
  });
});
