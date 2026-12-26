import type { HistogramValue, Labels, MetricSeries } from './metrics.js';

interface Reported {
  readonly time: number;
  readonly values: ReadonlyMap<string, unknown>;
}

export interface Report {
  readonly since: number;
  readonly series: readonly MetricSeries<unknown>[];
}

export class DeltaReports {
  private readonly reported = new Map<string, Reported>();

  constructor(private readonly startTime: number) {}

  report(metric: string, series: readonly MetricSeries<unknown>[]): Report {
    const last = this.reported.get(metric);
    return {
      since: last?.time ?? this.startTime,
      series: series
        .map(({ labels, value }) => ({
          labels,
          value: increase(value, last?.values.get(keyOf(labels))),
        }))
        .filter(({ value }) => !isNothing(value)),
    };
  }

  delivered(
    metric: string,
    series: readonly MetricSeries<unknown>[],
    time: number,
  ): void {
    this.reported.set(metric, {
      time,
      values: new Map(series.map((one) => [keyOf(one.labels), one.value])),
    });
  }
}

function keyOf(labels: Labels): string {
  return JSON.stringify(labels);
}

function increase(value: unknown, last: unknown): unknown {
  if (isHistogramValue(value)) {
    return isHistogramValue(last) && value.count >= last.count
      ? histogramIncrease(value, last)
      : value;
  }
  return Number(value) >= Number(last) ? Number(value) - Number(last) : value;
}

function histogramIncrease(
  value: HistogramValue,
  last: HistogramValue,
): HistogramValue {
  return {
    counts: value.counts.map((count, index) => count - last.counts[index]),
    sum: value.sum - last.sum,
    count: value.count - last.count,
  };
}

function isNothing(value: unknown): boolean {
  return isHistogramValue(value) ? value.count === 0 : value === 0;
}

function isHistogramValue(value: unknown): value is HistogramValue {
  return typeof value === 'object' && value !== null && 'counts' in value;
}
