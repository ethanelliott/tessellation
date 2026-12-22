import type { Logger } from '../logging/logger.js';
import { nanos, otlpAttributes, postOtlp, resource } from '../otlp/otlp.js';
import { Histogram, type Labels, type Metric } from './metrics.js';
import type { MetricsRegistry } from './registry.js';

export interface OtlpMetricSettings {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly interval: number;
  readonly resource: Readonly<Record<string, string>>;
}

const CUMULATIVE = 2;

export class OtlpMetricExporter {
  private readonly startTime = Date.now();
  private timer: NodeJS.Timeout | undefined;
  private sending: Promise<void> = Promise.resolve();

  constructor(
    private readonly registry: MetricsRegistry,
    private readonly settings: OtlpMetricSettings,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.timer ??= setInterval(
      () => void this.export(),
      this.settings.interval,
    ).unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.export();
  }

  async export(): Promise<void> {
    this.sending = this.sending.then(async () => this.send());
    return this.sending;
  }

  private async send(): Promise<void> {
    const metrics = await this.registry.collect((metric, error) =>
      this.log.warn('Could not collect a metric', { metric, err: error }),
    );
    const now = Date.now();
    const defaults = this.registry.defaultLabels;
    const failure = await postOtlp(this.settings, () => ({
      resourceMetrics: [
        {
          resource: resource(this.settings.resource),
          scopeMetrics: [
            {
              scope: { name: 'tessellation' },
              metrics: metrics.map((metric) =>
                this.metric(metric, defaults, now),
              ),
            },
          ],
        },
      ],
    }));
    if (failure !== undefined) {
      this.log.warn('Could not export metrics', {
        reason: failure,
        metrics: metrics.length,
      });
    }
  }

  private metric(
    metric: Metric<unknown>,
    defaults: Labels,
    now: number,
  ): unknown {
    const times = {
      startTimeUnixNano: nanos(this.startTime),
      timeUnixNano: nanos(now),
    };
    const described = { name: metric.name, description: metric.help };
    if (metric instanceof Histogram) {
      return {
        ...described,
        histogram: {
          aggregationTemporality: CUMULATIVE,
          dataPoints: metric.seriesValues().map(({ labels, value }) => ({
            ...times,
            attributes: otlpAttributes({ ...defaults, ...labels }),
            count: String(value.count),
            sum: value.sum,
            bucketCounts: value.counts.map(String),
            explicitBounds: metric.buckets,
          })),
        },
      };
    }
    const dataPoints = metric.seriesValues().map(({ labels, value }) => ({
      ...times,
      attributes: otlpAttributes({ ...defaults, ...labels }),
      asDouble: Number(value),
    }));
    return metric.type === 'counter'
      ? {
          ...described,
          sum: {
            aggregationTemporality: CUMULATIVE,
            isMonotonic: true,
            dataPoints,
          },
        }
      : { ...described, gauge: { dataPoints } };
  }
}
