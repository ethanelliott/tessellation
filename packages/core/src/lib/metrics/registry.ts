import {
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

/**
 * The application's metrics. Asking for an existing metric returns it.
 * Metrics are always recorded; `provideMetrics()` serves and exports them.
 *
 * ```ts
 * inject(MetricsRegistry).counter('mails_sent_total', 'Mails sent.').inc();
 * ```
 */
export class MetricsRegistry {
  static readonly providedIn = 'root';

  private readonly metrics = new Map<string, Metric<unknown>>();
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

  /** Labels added to every series, such as `{ service: 'orders' }`. */
  setDefaultLabels(labels: Labels): void {
    this.defaults = { ...labels };
  }

  /** Labels added to every series. */
  get defaultLabels(): Labels {
    return this.defaults;
  }

  /** Runs every metric's collect hook, and returns the metrics. */
  async collect(): Promise<Metric<unknown>[]> {
    const metrics = [...this.metrics.values()];
    await Promise.all(metrics.map(async (metric) => metric.collect()));
    return metrics;
  }

  /** All metrics in the Prometheus text format. */
  async render(): Promise<string> {
    const metrics = await this.collect();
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
