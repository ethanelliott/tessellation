import { open } from 'node:fs/promises';
import { PerformanceObserver } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  type Application,
  createApplication,
  HealthServer,
  inject,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  onStart,
  provide,
  provideConfigValues,
  provideHealthServer,
  provideMetrics,
} from '../../index.js';
import { registerProcessMetrics } from './process-metrics.js';

describe('MetricsRegistry', () => {
  it('removes the series that have the given labels', () => {
    const registry = new MetricsRegistry();
    const links = registry.gauge('links', 'Links.', { labels: ['from', 'to'] });
    links.set(1, { from: 'a', to: 1 });
    links.set(2, { from: 'a', to: 2 });
    links.set(3, { from: 'b', to: 1 });
    const left = (): number[] => links.seriesValues().map(({ value }) => value);

    links.remove({ from: 'c' });
    links.remove({ from: 'a', to: '1' });
    expect(left()).toEqual([2, 3]);
    links.remove({ from: 'a' });
    expect(left()).toEqual([3]);

    links.inc({ from: 'a', to: 2 });
    expect(links.get({ from: 'a', to: 2 })).toBe(1);
    expect(() => links.remove({ machine: 'b' })).toThrow(
      'Metric "links" has no label "machine".',
    );
  });

  it('renders counters, gauges and histograms in the Prometheus format', async () => {
    const registry = new MetricsRegistry();
    const requests = registry.counter('requests_total', 'Requests served.', {
      labels: ['method', 'status'],
    });
    const inFlight = registry.gauge('in_flight', 'Requests in flight.');
    const duration = registry.histogram('duration_seconds', 'Duration.', {
      buckets: [0.1, 1],
    });

    requests.inc({ method: 'GET', status: 200 });
    requests.inc({ method: 'GET', status: 200 }, 2);
    requests.inc({ method: 'POST', status: 500 });
    inFlight.inc();
    inFlight.inc();
    inFlight.dec();
    for (const value of [0.05, 0.5, 0.7, 3]) {
      duration.observe(value);
    }

    expect(await registry.render()).toBe(
      [
        '# HELP requests_total Requests served.',
        '# TYPE requests_total counter',
        'requests_total{method="GET",status="200"} 3',
        'requests_total{method="POST",status="500"} 1',
        '# HELP in_flight Requests in flight.',
        '# TYPE in_flight gauge',
        'in_flight 1',
        '# HELP duration_seconds Duration.',
        '# TYPE duration_seconds histogram',
        'duration_seconds_bucket{le="0.1"} 1',
        'duration_seconds_bucket{le="1"} 3',
        'duration_seconds_bucket{le="+Inf"} 4',
        'duration_seconds_sum 4.25',
        'duration_seconds_count 4',
        '',
      ].join('\n'),
    );
  });

  it('adds default labels and escapes values', async () => {
    const registry = new MetricsRegistry();
    registry.setDefaultLabels({ service: 'orders' });
    registry
      .gauge('info', 'Multi\nline help.', { labels: ['note'] })
      .set(1, { note: 'a "quoted"\\ value' });

    expect(await registry.render()).toContain('# HELP info Multi\\nline help.');
    expect(await registry.render()).toContain(
      'info{service="orders",note="a \\"quoted\\"\\\\ value"} 1',
    );
  });

  it('returns existing metrics by name and rejects conflicting ones', () => {
    const registry = new MetricsRegistry();
    const counter = registry.counter('jobs_total', 'Jobs.', {
      labels: ['queue'],
    });

    expect(registry.counter('jobs_total', 'Jobs.', { labels: ['queue'] })).toBe(
      counter,
    );
    expect(() => registry.gauge('jobs_total', 'Jobs.')).toThrow(
      'Metric "jobs_total" already exists as a counter with labels [queue].',
    );
  });

  it('validates names, labels and values', () => {
    const registry = new MetricsRegistry();
    const counter = registry.counter('c_total', 'C.', { labels: ['a'] });

    expect(() => registry.counter('bad-name', 'x')).toThrow(
      'Invalid metric name',
    );
    expect(() =>
      registry.counter('x', 'x', { labels: ['__reserved'] }),
    ).toThrow('Invalid label name');
    expect(() => registry.histogram('h', 'h', { labels: ['le'] })).toThrow(
      'cannot use the label "le"',
    );
    expect(() => counter.inc()).toThrow('needs the label "a"');
    expect(() => counter.inc({ a: 1, b: 2 })).toThrow('has no label "b"');
    expect(() => counter.inc({ a: 1 }, -1)).toThrow('can only increase');
  });

  it('runs collect hooks before rendering', async () => {
    const registry = new MetricsRegistry();
    let depth = 0;
    registry.gauge('queue_depth', 'Queue depth.', {
      collect: (gauge) => {
        depth += 5;
        gauge.set(depth);
      },
    });

    expect(await registry.render()).toContain('queue_depth 5');
    expect(await registry.render()).toContain('queue_depth 10');
  });

  it('leaves out a metric whose collect hook fails, and reports it', async () => {
    const registry = new MetricsRegistry();
    registry.counter('fine_total', 'Fine.').inc();
    registry.gauge('broken', 'Broken.', {
      collect: () => {
        throw new Error('no database');
      },
    });
    const failures: string[] = [];

    const text = await registry.render((metric, error) =>
      failures.push(`${metric}: ${String(error)}`),
    );

    expect(text).toContain('fine_total 1');
    expect(text).not.toContain('broken');
    expect(failures).toEqual(['broken: Error: no database']);
    await expect(registry.render()).rejects.toThrow('no database');
  });

  it('updates several metrics from one computation', async () => {
    const registry = new MetricsRegistry();
    const orders = registry.gauge('orders', 'Orders.');
    const owed = registry.gauge('owed', 'Owed.', { labels: ['currency'] });
    const counted: string[] = [];
    let runs = 0;
    registry.collectTogether([orders, owed], async () => {
      await Promise.resolve();
      runs += 1;
      if (runs === 3) {
        throw new Error('no database');
      }
      orders.set(runs);
      owed.reset();
      owed.set(runs * 10, { currency: runs === 1 ? 'CAD' : 'EUR' });
    });
    registry.counter('fine_total', 'Fine.').inc();

    const first = await registry.render();
    const second = await registry.render();
    const third = await registry.render((metric) => counted.push(metric));

    expect(first).toContain('orders 1\n');
    expect(first).toContain('owed{currency="CAD"} 10');
    expect(second).toContain('orders 2\n');
    expect(second).toContain('owed{currency="EUR"} 20');
    expect(second).not.toContain('CAD');
    expect(third).toContain('fine_total 1');
    expect(third).not.toContain('orders');
    expect(third).not.toContain('owed');
    expect(counted).toEqual(['orders', 'owed']);
    expect([orders.isObserved, owed.isObserved]).toEqual([true, true]);
    expect(() =>
      new MetricsRegistry().collectTogether([orders], () => undefined),
    ).toThrow('"orders" is not one');
  });

  it('times with histograms', () => {
    const histogram = new MetricsRegistry().histogram('t', 't', {
      labels: ['op'],
    });
    const end = histogram.startTimer({ op: 'read' });

    expect(end()).toBeGreaterThanOrEqual(0);
  });
});

describe('provideMetrics', () => {
  const apps: Application[] = [];
  afterEach(async () => {
    await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  });

  it('serves metrics, including process metrics, on the health server', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          health: { port: 0, host: '127.0.0.1' },
          metrics: { defaultLabels: { service: 'test' } },
        }),
        provideHealthServer(),
        provideMetrics(),
      ],
    });
    apps.push(app);
    await app.start();
    app.injector.get(MetricsRegistry).counter('custom_total', 'Custom.').inc();

    const response = await fetch(
      `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}/metrics`,
    );
    const text = await response.text();

    expect(response.headers.get('content-type')).toBe(
      'text/plain; version=0.0.4; charset=utf-8',
    );
    expect(text).toContain('custom_total{service="test"} 1');
    expect(text).toMatch(/process_resident_memory_bytes\{service="test"\} \d+/);
    expect(text).toContain(
      'nodejs_eventloop_delay_seconds{service="test",quantile="0.99"}',
    );
    expect(text).toContain(
      `nodejs_version_info{service="test",version="${process.version}"} 1`,
    );
  });

  describe('process metrics', () => {
    async function values(
      registry: MetricsRegistry,
    ): Promise<Record<string, number>> {
      const lines = (await registry.render()).split('\n');
      return Object.fromEntries(
        lines
          .filter((line) => line !== '' && !line.startsWith('#'))
          .map((line) => line.split(' '))
          .map(([name, value]) => [name, Number(value)]),
      );
    }

    const registry = new MetricsRegistry();
    let stop: () => void;
    beforeAll(() => {
      stop = registerProcessMetrics(registry);
    });
    afterAll(() => stop());

    it('add up the CPU time', async () => {
      const {
        process_cpu_seconds_total: total,
        process_cpu_user_seconds_total: user,
        process_cpu_system_seconds_total: system,
      } = await values(registry);

      expect(total).toBeGreaterThan(0);
      expect(total).toBeCloseTo(user + system, 1);
    });

    it.runIf(PerformanceObserver.supportedEntryTypes.includes('gc'))(
      'time garbage collections by kind',
      async () => {
        const major = 'nodejs_gc_duration_seconds_count{kind="major"}';
        const before = (await values(registry))[major] ?? 0;
        setFlagsFromString('--expose-gc');
        const collect = runInNewContext('gc') as () => void;
        collect();

        await expect
          .poll(async () => (await values(registry))[major])
          .toBeGreaterThan(before);
        const recorded = await values(registry);
        const seconds =
          recorded['nodejs_gc_duration_seconds_sum{kind="major"}'];
        expect(seconds).toBeGreaterThan(0);
        expect(seconds).toBeLessThan(5);

        stop();
        const stopped = (await values(registry))[major];
        collect();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect((await values(registry))[major]).toBe(stopped);
      },
    );

    it.runIf(process.platform === 'linux')(
      'count the file descriptors on Linux',
      async () => {
        const before = await values(registry);
        const files = await Promise.all(
          Array.from({ length: 20 }, async () => open(process.execPath)),
        );
        const after = await values(registry);
        await Promise.all(files.map(async (file) => file.close()));

        expect(
          after['process_open_fds'] - before['process_open_fds'],
        ).toBeGreaterThanOrEqual(15);
        expect(after['process_max_fds']).toBeGreaterThan(
          after['process_open_fds'],
        );
      },
    );
  });

  it('serves metrics recorded by modules provided before it', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ health: { port: 0, host: '127.0.0.1' } }),
        onStart(() => {
          inject(MetricsRegistry).counter('early_total', 'Early.').inc();
        }),
        provideHealthServer(),
        provideMetrics({ processMetrics: false }),
      ],
    });
    apps.push(app);
    await app.start();

    const response = await fetch(
      `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}/metrics`,
    );

    expect(await response.text()).toContain('early_total 1');
  });

  it('can move the path and skip process metrics', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          health: { port: 0, host: '127.0.0.1' },
          metrics: { path: '/prom', processMetrics: false },
        }),
        provideHealthServer(),
        provideMetrics(),
      ],
    });
    apps.push(app);
    await app.start();
    const base = `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}`;

    expect(await (await fetch(`${base}/prom`)).text()).not.toContain(
      'process_',
    );
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
  });

  it('warns when there is no health server to serve them', async () => {
    const logs: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({}),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        provideMetrics({ processMetrics: false }),
      ],
    });
    apps.push(app);
    await app.start();

    expect(logs.find((record) => record.level === 'warn')?.message).toContain(
      'Metrics are collected but not served',
    );
  });
});

describe('MetricsRegistry histograms', () => {
  it('rejects re-registering a histogram with different buckets', () => {
    const registry = new MetricsRegistry();
    const first = registry.histogram('size', 'Size.', { buckets: [1, 10] });

    expect(registry.histogram('size', 'Size.', { buckets: [10, 1] })).toBe(
      first,
    );
    expect(registry.histogram('size', 'Size.')).toBe(first);
    expect(() =>
      registry.histogram('size', 'Size.', { buckets: [1, 100] }),
    ).toThrow('already exists with buckets [1, 10]');
  });
});
