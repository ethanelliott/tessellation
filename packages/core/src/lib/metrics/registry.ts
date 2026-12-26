import { untraced } from '../tracing/tracing.js';
import {
  COLLECTED_TOGETHER,
  Counter,
  Gauge,
  Histogram,
  type HistogramOptions,
  type Labels,
  type Metric,
  type MetricOptions,
} from './metrics.js';

interface MetricIdentity<M extends Metric<unknown>> {
  readonly name: string;
  readonly type: M['type'];
  readonly labels: readonly string[] | undefined;
}

interface Collection {
  readonly metrics: readonly Metric<unknown>[];
  readonly run: () => void | Promise<void>;
}

/** Told the name of a metric whose collect hook failed, and the error. */
export type CollectFailure = (metric: string, error: unknown) => void;

/**
 * The application's metrics. Asking for an existing metric returns it.
 * Metrics are always recorded; `provideMetrics()` serves and exports them.
 *
 * ```ts
 * inject(MetricsRegistry).counter('mails_sent_total', 'Mails sent.').inc();
 * ```
 */
export class MetricsRegistry {
  private readonly metrics = new Map<string, Metric<unknown>>();
  private readonly together: Collection[] = [];
  private defaults: Labels = {};

  counter(
    name: string,
    help: string,
    options: MetricOptions<Counter> = {},
  ): Counter {
    return this.register(
      { name, type: 'counter', labels: options.labels },
      () => new Counter(name, help, options),
    );
  }

  gauge(name: string, help: string, options: MetricOptions<Gauge> = {}): Gauge {
    return this.register(
      { name, type: 'gauge', labels: options.labels },
      () => new Gauge(name, help, options),
    );
  }

  histogram(
    name: string,
    help: string,
    options: HistogramOptions = {},
  ): Histogram {
    const histogram = this.register(
      { name, type: 'histogram', labels: options.labels },
      () => new Histogram(name, help, options),
    );
    if (options.buckets !== undefined) {
      const buckets = [...new Set(options.buckets)].sort((a, b) => a - b);
      if (buckets.join() !== histogram.buckets.join()) {
        throw new Error(
          `Histogram "${name}" already exists with buckets [${histogram.buckets.join(', ')}].`,
        );
      }
    }
    return histogram;
  }

  /**
   * Updates several metrics from one computation: `update` runs once before
   * each scrape or export, like the `collect` hook of a metric. If it throws,
   * all of `metrics` are left out.
   *
   * ```ts
   * const settled = registry.gauge('groups_settled', 'Settled groups.');
   * const owed = registry.gauge('outstanding_amount', 'Money owed.', { labels: ['currency'] });
   *
   * registry.collectTogether([settled, owed], async () => {
   *   const all = await inject(Balances).all();
   *   settled.set(all.filter((balance) => balance.settled).length);
   *   owed.reset();
   *   for (const { currency, amount } of totals(all)) {
   *     owed.set(amount, { currency });
   *   }
   * });
   * ```
   */
  collectTogether(
    metrics: readonly Metric<unknown>[],
    update: () => void | Promise<void>,
  ): void {
    for (const metric of metrics) {
      if (this.metrics.get(metric.name) !== metric) {
        throw new Error(
          `collectTogether() takes metrics of its own registry, and "${metric.name}" is not one.`,
        );
      }
      COLLECTED_TOGETHER.add(metric);
    }
    this.together.push({ metrics: [...metrics], run: update });
  }

  /** Labels added to every series, such as `{ service: 'orders' }`. */
  setDefaultLabels(labels: Labels): void {
    this.defaults = { ...labels };
  }

  /** Labels added to every series. */
  get defaultLabels(): Labels {
    return this.defaults;
  }

  /**
   * Runs every collect hook, untraced, and returns the metrics. With `failed`,
   * a metric whose hook throws is reported to it and left out; without it,
   * the error is thrown.
   */
  async collect(failed?: CollectFailure): Promise<Metric<unknown>[]> {
    const metrics = [...this.metrics.values()];
    const left = new Set(metrics);
    const collections: readonly Collection[] = [
      ...metrics.map((metric) => ({
        metrics: [metric],
        run: () => metric.collect(),
      })),
      ...this.together,
    ];
    await Promise.all(
      collections.map(async (collection) => {
        try {
          await untraced(() => collection.run());
        } catch (error) {
          if (failed === undefined) {
            throw error;
          }
          for (const metric of collection.metrics) {
            left.delete(metric);
            failed(metric.name, error);
          }
        }
      }),
    );
    return [...left];
  }

  /** All metrics in the Prometheus text format. `failed` is as in `collect()`. */
  async render(failed?: CollectFailure): Promise<string> {
    const metrics = await this.collect(failed);
    return `${metrics.flatMap((metric) => metric.render(this.defaults)).join('\n')}\n`;
  }

  private register<M extends Metric<unknown>>(
    { name, type, labels }: MetricIdentity<M>,
    create: () => M,
  ): M {
    const existing = this.metrics.get(name);
    if (existing === undefined) {
      const metric = create();
      this.metrics.set(name, metric);
      return metric;
    }
    if (
      existing.type !== type ||
      existing.labelNames.join() !== (labels ?? []).join()
    ) {
      throw new Error(
        `Metric "${name}" already exists as a ${existing.type} with labels [${existing.labelNames.join(', ')}].`,
      );
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- one metric per name, and its type and labels were checked above.
    return existing as M;
  }
}
