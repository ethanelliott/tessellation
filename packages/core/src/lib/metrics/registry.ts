import {
  Counter,
  DEFAULT_BUCKETS,
  Gauge,
  Histogram,
  type Labels,
  type Metric,
  type MetricOptions,
} from './metrics.js';

/**
 * Holds the application's metrics, provided in root. Asking for a metric
 * that exists returns it, so modules can share one by name.
 *
 * ```ts
 * class Mailer {
 *   private readonly sent = inject(MetricsRegistry).counter(
 *     'mails_sent_total', 'Mails sent.', { labels: ['template'] },
 *   );
 *   send(template: string) { ...; this.sent.inc({ template }); }
 * }
 * ```
 */
export class MetricsRegistry {
  private readonly metrics = new Map<string, Metric<unknown>>();
  private defaults: Labels = {};

  counter(
    name: string,
    help: string,
    options: MetricOptions<Counter> = {},
  ): Counter {
    return this.register(
      name,
      'counter',
      options.labels,
      () => new Counter(name, help, options.labels ?? [], options.collect),
    );
  }

  gauge(name: string, help: string, options: MetricOptions<Gauge> = {}): Gauge {
    return this.register(
      name,
      'gauge',
      options.labels,
      () => new Gauge(name, help, options.labels ?? [], options.collect),
    );
  }

  histogram(
    name: string,
    help: string,
    options: MetricOptions<Histogram> & { buckets?: readonly number[] } = {},
  ): Histogram {
    const histogram = this.register(
      name,
      'histogram',
      options.labels,
      () =>
        new Histogram(
          name,
          help,
          options.labels ?? [],
          options.buckets ?? DEFAULT_BUCKETS,
          options.collect,
        ),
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

  /** All metrics in the Prometheus text exposition format (version 0.0.4). */
  async render(): Promise<string> {
    const metrics = [...this.metrics.values()];
    await Promise.all(metrics.map((metric) => metric.collect()));
    return `${metrics.flatMap((metric) => metric.render(this.defaults)).join('\n')}\n`;
  }

  private register<M extends Metric<unknown>>(
    name: string,
    type: M['type'],
    labels: readonly string[] | undefined,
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
    return existing as M;
  }
}
