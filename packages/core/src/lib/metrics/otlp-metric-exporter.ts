import type { Logger } from '../logging/logger.js';
import { nanos, otlpAttributes, postOtlp, resource } from '../otlp/otlp.js';
import { DeltaReports, type Report } from './delta.js';
import {
  Histogram,
  type HistogramValue,
  type Metric,
  type MetricSeries,
  takeExtremes,
} from './metrics.js';
import type { MetricsRegistry } from './registry.js';

export interface OtlpMetricSettings {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly interval: number;
  readonly temporality: MetricTemporality;
  readonly resource: Readonly<Record<string, string>>;
}

export type MetricTemporality = 'cumulative' | 'delta' | 'lowmemory';

interface Collected {
  readonly metric: Metric<unknown>;
  readonly series: readonly MetricSeries<unknown>[];
}

const DELTA = 1;
const CUMULATIVE = 2;

export class OtlpMetricExporter {
  private readonly startTime = Date.now();
  private readonly deltas = new DeltaReports(this.startTime);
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
    const collected = metrics.map((metric) => ({
      metric,
      series: metric.seriesValues(),
    }));
    this.noteExtremes(metrics);
    const failure = await postOtlp(this.settings, () => ({
      resourceMetrics: [
        {
          resource: resource(this.settings.resource),
          scopeMetrics: [
            {
              scope: { name: 'tessellation' },
              metrics: collected.map((one) => this.metric(one, now)),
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
      return;
    }
    for (const { metric, series } of collected) {
      if (this.isDelta(metric)) {
        this.deltas.delivered(metric.name, series, now);
      }
    }
  }

  private noteExtremes(metrics: readonly Metric<unknown>[]): void {
    for (const metric of metrics) {
      if (metric instanceof Histogram && this.isDelta(metric)) {
        this.deltas.observed(metric.name, takeExtremes(metric));
      }
    }
  }

  private metric({ metric, series }: Collected, now: number): unknown {
    const isDelta = this.isDelta(metric);
    const report: Report = isDelta
      ? this.deltas.report(metric.name, series)
      : { since: this.startTime, series };
    const defaults = this.registry.defaultLabels;
    const dataPoints = report.series.map(({ labels, value, extremes }) => ({
      startTimeUnixNano: nanos(report.since),
      timeUnixNano: nanos(now),
      attributes: otlpAttributes({ ...defaults, ...labels }),
      ...(metric instanceof Histogram
        ? { ...histogramPoint(metric, value), ...extremes }
        : { asDouble: Number(value) }),
    }));
    return {
      name: metric.name,
      description: metric.help,
      unit: metric.unit,
      ...typedPoints(metric, isDelta ? DELTA : CUMULATIVE, dataPoints),
    };
  }

  private isDelta(metric: Metric<unknown>): boolean {
    const { temporality } = this.settings;
    return (
      metric.type !== 'gauge' &&
      (temporality === 'delta' ||
        (temporality === 'lowmemory' && !metric.isObserved))
    );
  }
}

function histogramPoint(metric: Histogram, value: unknown): object {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the values of a Histogram.
  const { count, sum, counts } = value as HistogramValue;
  return {
    count: String(count),
    sum,
    bucketCounts: counts.map(String),
    explicitBounds: metric.buckets,
  };
}

function typedPoints(
  { type }: Metric<unknown>,
  aggregationTemporality: number,
  dataPoints: readonly unknown[],
): Record<string, unknown> {
  switch (type) {
    case 'histogram': {
      return { histogram: { aggregationTemporality, dataPoints } };
    }
    case 'counter': {
      return { sum: { aggregationTemporality, isMonotonic: true, dataPoints } };
    }
    case 'gauge': {
      return { gauge: { dataPoints } };
    }
  }
}
