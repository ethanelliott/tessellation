import {
  type Extremes,
  type ExtremesByLabels,
  type HistogramValue,
  type Labels,
  type MetricSeries,
  widest,
} from './metrics.js';

interface Reported {
  readonly time: number;
  readonly values: ReadonlyMap<string, unknown>;
}

interface ReportedSeries extends MetricSeries<unknown> {
  readonly extremes?: Extremes | undefined;
}

export interface Report {
  readonly since: number;
  readonly series: readonly ReportedSeries[];
}

export class DeltaReports {
  private readonly reported = new Map<string, Reported>();
  private readonly extremes = new Map<string, Map<string, Extremes>>();

  constructor(private readonly startTime: number) {}

  observed(metric: string, extremes: ExtremesByLabels): void {
    const waiting = this.extremes.get(metric) ?? new Map<string, Extremes>();
    for (const [labels, found] of extremes) {
      const key = keyOf(labels);
      waiting.set(key, widest(waiting.get(key), found));
    }
    this.extremes.set(metric, waiting);
  }

  report(metric: string, series: readonly MetricSeries<unknown>[]): Report {
    const last = this.reported.get(metric);
    const extremes = this.extremes.get(metric);
    return {
      since: last?.time ?? this.startTime,
      series: series
        .map(({ labels, value }) => ({
          labels,
          value: increase(value, last?.values.get(keyOf(labels))),
          extremes: extremes?.get(keyOf(labels)),
        }))
        .filter(({ value }) => !isNothing(value)),
    };
  }

  delivered(
    metric: string,
    series: readonly MetricSeries<unknown>[],
    time: number,
  ): void {
    this.extremes.delete(metric);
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
