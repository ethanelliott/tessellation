import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createApplication,
  LOG_SINK,
  Logger,
  MetricsRegistry,
  OtelConfig,
  provide,
  provideConfigOptions,
} from '../../index.js';
import {
  type MetricTemporality,
  OtlpMetricExporter,
} from './otlp-metric-exporter.js';

interface DataPoint {
  startTimeUnixNano: string;
  timeUnixNano: string;
  asDouble?: number;
  count?: string;
  sum?: number;
  bucketCounts?: string[];
  min?: number;
  max?: number;
}

interface Exported {
  name: string;
  unit?: string;
  sum?: { aggregationTemporality: number; dataPoints: DataPoint[] };
  gauge?: { dataPoints: DataPoint[] };
  histogram?: { aggregationTemporality: number; dataPoints: DataPoint[] };
}

let statuses: number[] = [];
let received: Exported[][] = [];

beforeEach(() => {
  statuses = [];
  received = [];
  vi.useFakeTimers({ toFake: ['Date'], now: 1000 });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const status = statuses.shift() ?? 200;
    if (status === 200) {
      const body = JSON.parse(init.body) as {
        resourceMetrics: { scopeMetrics: { metrics: Exported[] }[] }[];
      };
      received.push(body.resourceMetrics[0].scopeMetrics[0].metrics);
    }
    return Promise.resolve(new Response(null, { status }));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(temporality: MetricTemporality): {
  registry: MetricsRegistry;
  exportAt: (time: number) => Promise<Map<string, Exported>>;
} {
  const app = createApplication({
    providers: [
      provideConfigOptions({ directory: null }),
      provide(LOG_SINK, { useValue: { write: () => undefined } }),
    ],
  });
  const registry = new MetricsRegistry();
  const exporter = new OtlpMetricExporter(
    registry,
    {
      url: 'http://collector.test/v1/metrics',
      headers: {},
      resource: {},
      interval: 1000,
      temporality,
    },
    app.get(Logger),
  );
  return {
    registry,
    exportAt: async (time) => {
      vi.setSystemTime(time);
      const before = received.length;
      await exporter.export();
      return new Map(
        (received.length > before ? (received.at(-1) ?? []) : []).map((one) => [
          one.name,
          one,
        ]),
      );
    },
  };
}

const nanos = (milliseconds: number): string => `${milliseconds}000000`;

describe('OtlpMetricExporter', () => {
  it('sends totals since the start by default', async () => {
    const { registry, exportAt } = setup('cumulative');
    const orders = registry.counter('orders_total', 'Orders.');
    orders.inc(undefined, 2);
    await exportAt(2000);
    orders.inc();

    expect((await exportAt(3000)).get('orders_total')?.sum).toEqual({
      aggregationTemporality: 2,
      isMonotonic: true,
      dataPoints: [
        {
          startTimeUnixNano: nanos(1000),
          timeUnixNano: nanos(3000),
          attributes: [],
          asDouble: 3,
        },
      ],
    });
  });

  it('sends what was added since the last export as deltas', async () => {
    const { registry, exportAt } = setup('delta');
    const orders = registry.counter('orders_total', 'Orders.', {
      labels: ['kind'],
    });
    const charges = registry.histogram('charge_seconds', 'Charges.', {
      buckets: [1],
    });
    const waiting = registry.gauge('waiting', 'Waiting.');
    orders.inc({ kind: 'web' }, 2);
    charges.observe(0.5);
    waiting.set(4);
    const first = await exportAt(2000);
    expect(first.get('orders_total')?.sum).toMatchObject({
      aggregationTemporality: 1,
      dataPoints: [{ startTimeUnixNano: nanos(1000), asDouble: 2 }],
    });

    orders.inc({ kind: 'web' }, 3);
    orders.inc({ kind: 'app' });
    charges.observe(5);
    const second = await exportAt(3000);
    expect(second.get('orders_total')?.sum?.dataPoints).toMatchObject([
      { startTimeUnixNano: nanos(2000), asDouble: 3 },
      { startTimeUnixNano: nanos(2000), asDouble: 1 },
    ]);
    expect(second.get('charge_seconds')?.histogram).toMatchObject({
      aggregationTemporality: 1,
      dataPoints: [{ count: '1', sum: 5, bucketCounts: ['0', '1'] }],
    });
    expect(second.get('waiting')?.gauge?.dataPoints).toMatchObject([
      { startTimeUnixNano: nanos(1000), asDouble: 4 },
    ]);

    orders.inc({ kind: 'app' });
    const third = await exportAt(4000);
    expect(third.get('orders_total')?.sum?.dataPoints).toMatchObject([
      { asDouble: 1, attributes: [{ value: { stringValue: 'app' } }] },
    ]);
    expect(third.get('charge_seconds')?.histogram?.dataPoints).toEqual([]);
  });

  it('adds what a failed export did not deliver to the next delta', async () => {
    const { registry, exportAt } = setup('delta');
    const orders = registry.counter('orders_total', 'Orders.');
    orders.inc();
    await exportAt(2000);

    orders.inc();
    statuses = [503];
    expect(await exportAt(3000)).toEqual(new Map());
    orders.inc();
    expect(
      (await exportAt(4000)).get('orders_total')?.sum?.dataPoints,
    ).toMatchObject([{ startTimeUnixNano: nanos(2000), asDouble: 2 }]);
  });

  it('sends the least and the greatest value of each delta', async () => {
    const { registry, exportAt } = setup('delta');
    const charges = registry.histogram('charge_seconds', 'Charges.', {
      labels: ['kind'],
    });
    const extremesAt = async (time: number): Promise<unknown> =>
      (await exportAt(time))
        .get('charge_seconds')
        ?.histogram?.dataPoints.map(({ min, max }) => ({ min, max }));
    charges.observe(3, { kind: 'web' });
    charges.observe(0.5, { kind: 'web' });
    charges.observe(20, { kind: 'web' });
    charges.observe(-1, { kind: 'app' });
    await expect(extremesAt(2000)).resolves.toEqual([
      { min: 0.5, max: 20 },
      { min: -1, max: -1 },
    ]);

    charges.observe(4, { kind: 'web' });
    await expect(extremesAt(3000)).resolves.toEqual([{ min: 4, max: 4 }]);

    charges.observe(9, { kind: 'web' });
    statuses = [503];
    await exportAt(4000);
    charges.observe(2, { kind: 'web' });
    await expect(extremesAt(5000)).resolves.toEqual([{ min: 2, max: 9 }]);
  });

  it('leaves the least and the greatest value out of totals', async () => {
    const { registry, exportAt } = setup('cumulative');
    registry.histogram('charge_seconds', 'Charges.').observe(1);

    const point = (await exportAt(2000)).get('charge_seconds')?.histogram
      ?.dataPoints[0];
    expect(point).toMatchObject({ count: '1', sum: 1 });
    expect(point).not.toHaveProperty('min');
    expect(point).not.toHaveProperty('max');
  });

  it('starts again from a total that went back', async () => {
    const { registry, exportAt } = setup('delta');
    const seen = registry.counter('seen_total', 'Seen.');
    const charges = registry.histogram('charge_seconds', 'Charges.');
    seen.set(10);
    charges.observe(1);
    charges.observe(1);
    await exportAt(2000);

    seen.set(4);
    charges.reset();
    charges.observe(3);
    const next = await exportAt(3000);
    expect(next.get('seen_total')?.sum?.dataPoints[0].asDouble).toBe(4);
    expect(next.get('charge_seconds')?.histogram?.dataPoints[0].sum).toBe(3);
  });

  it('forgets the extremes of a series that was removed', async () => {
    const { registry, exportAt } = setup('delta');
    const charges = registry.histogram('charge_seconds', 'Charges.', {
      labels: ['machine'],
    });
    for (const machine of ['a', 'b']) {
      charges.observe(9, { machine });
    }
    charges.remove({ machine: 'a' });
    charges.observe(1, { machine: 'a' });

    const points = (await exportAt(2000)).get('charge_seconds')?.histogram
      ?.dataPoints;
    expect(points?.map(({ max }) => max)).toEqual([9, 1]);
  });

  it('keeps what it knows of a metric it could not collect', async () => {
    const { registry, exportAt } = setup('delta');
    let isDown = false;
    registry.counter('seen_total', 'Seen.', {
      collect: (metric) => {
        if (isDown) {
          throw new Error('no database');
        }
        metric.set(10);
      },
    });
    await exportAt(2000);
    isDown = true;
    await exportAt(3000);
    isDown = false;

    expect((await exportAt(4000)).get('seen_total')?.sum?.dataPoints).toEqual(
      [],
    );
  });

  it('keeps counters read from elsewhere cumulative with lowmemory', async () => {
    const { registry, exportAt } = setup('lowmemory');
    registry.counter('cpu_total', 'CPU.', {
      collect: (metric) => metric.set(7),
    });
    registry.counter('orders_total', 'Orders.').inc();
    registry.histogram('charge_seconds', 'Charges.').observe(1);

    const metrics = await exportAt(2000);
    expect(metrics.get('cpu_total')?.sum?.aggregationTemporality).toBe(2);
    expect(metrics.get('orders_total')?.sum?.aggregationTemporality).toBe(1);
    expect(
      metrics.get('charge_seconds')?.histogram?.aggregationTemporality,
    ).toBe(1);
  });

  it('sends the unit of a metric', async () => {
    const { registry, exportAt } = setup('cumulative');
    registry.histogram('charge_seconds', 'Charges.', { unit: 's' });
    registry.gauge('waiting', 'Waiting.');

    const metrics = await exportAt(2000);
    expect(metrics.get('charge_seconds')?.unit).toBe('s');
    expect(metrics.get('waiting')).not.toHaveProperty('unit');
  });

  it.each([
    [undefined, 'cumulative'],
    ['Delta', 'delta'],
    ['LOWMEMORY', 'lowmemory'],
  ])('reads the standard variable: %s is %s', (preference, expected) => {
    const app = createApplication({
      providers: [
        provideConfigOptions({
          directory: null,
          env: {
            OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: preference,
          },
        }),
      ],
    });

    expect(app.get(OtelConfig).metrics.temporality).toBe(expected);
  });
});
