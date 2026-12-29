/** Label values for one series, by label name. */
export type Labels = Readonly<Record<string, string | number>>;

const METRIC_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

interface Series<V> {
  readonly labels: Labels;
  value: V;
}

/** One series of a metric and its value. */
export interface MetricSeries<V> {
  readonly labels: Labels;
  readonly value: V;
}

export interface MetricOptions<M> {
  /** Label names every observation must provide. */
  labels?: readonly string[];
  /**
   * The unit of the values in the UCUM notation, such as `s`, `By` or
   * `{order}`, exported over OTLP. In the Prometheus format only the name
   * says it.
   */
  unit?: string;
  /** Called before each scrape, to update the metric from elsewhere. Its queries and requests are not traced. */
  collect?: (metric: M) => void | Promise<void>;
}

export const COLLECTED_TOGETHER = new WeakSet<Metric<unknown>>();

/** A Prometheus metric: a family of series, one per combination of labels. */
export abstract class Metric<V = number> {
  abstract readonly type: 'counter' | 'gauge' | 'histogram';
  readonly labelNames: readonly string[];
  /** The unit of the values, such as `s` or `By`. */
  readonly unit: string | undefined;
  protected readonly series = new Map<string, Series<V>>();
  private readonly collectHook: MetricOptions<never>['collect'];

  constructor(
    readonly name: string,
    readonly help: string,
    options: MetricOptions<never> = {},
  ) {
    this.labelNames = options.labels ?? [];
    this.unit = options.unit;
    this.collectHook = options.collect;
    if (!METRIC_NAME.test(name)) {
      throw new Error(`Invalid metric name "${name}".`);
    }
    for (const label of this.labelNames) {
      if (!LABEL_NAME.test(label) || label.startsWith('__')) {
        throw new Error(`Invalid label name "${label}" on metric "${name}".`);
      }
    }
  }

  /** Whether a collect hook sets the values, from what is counted elsewhere. */
  get isObserved(): boolean {
    return this.collectHook !== undefined || COLLECTED_TOGETHER.has(this);
  }

  /** Runs the collect hook, if any. */
  collect(): void | Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each subclass's constructor takes a hook for its own type.
    return this.collectHook?.(this as never);
  }

  /** Removes every series. */
  reset(): void {
    this.series.clear();
  }

  /**
   * Removes the series with these labels, such as those of a machine that is
   * gone. With only some of the metric's labels, it removes every series that
   * has them. Does nothing when there is none.
   */
  remove(labels: Labels): void {
    this.refuseUnknown(labels);
    for (const [key, series] of this.series) {
      if (hasLabels(series.labels, labels)) {
        this.series.delete(key);
      }
    }
  }

  private refuseUnknown(labels: Labels): void {
    const unknown = Object.keys(labels).filter(
      (name) => !this.labelNames.includes(name),
    );
    if (unknown.length > 0) {
      throw new Error(
        `Metric "${this.name}" has no label "${unknown.join('", "')}".`,
      );
    }
  }

  protected entry(labels: Labels | undefined, initial: () => V): Series<V> {
    const names = this.labelNames;
    let key = '';
    if (names.length > 0 || labels !== undefined) {
      const given = labels ?? {};
      for (const name of names) {
        const value = given[name] as string | number | undefined;
        if (value === undefined) {
          throw new Error(`Metric "${this.name}" needs the label "${name}".`);
        }
        key += `${String(value)}\u0000`;
      }
      if (Object.keys(given).length !== names.length) {
        this.refuseUnknown(given);
      }
    }

    let series = this.series.get(key);
    if (series === undefined) {
      series = { labels: labels ?? {}, value: initial() };
      this.series.set(key, series);
    }
    return series;
  }

  /** Every series, with a copy of its value. */
  seriesValues(): MetricSeries<V>[] {
    return [...this.series.values()].map(({ labels, value }) => ({
      labels,
      value: structuredClone(value),
    }));
  }

  /** Lines of the Prometheus text format for this metric. */
  abstract render(defaultLabels: Labels): string[];

  protected renderValues(this: Metric, defaultLabels: Labels): string[] {
    const lines = this.header();
    for (const { labels, value } of this.series.values()) {
      lines.push(
        `${this.name}${formatLabels(defaultLabels, labels)} ${formatValue(value)}`,
      );
    }
    return lines;
  }

  protected header(): string[] {
    return [
      `# HELP ${this.name} ${escapeHelp(this.help)}`,
      `# TYPE ${this.name} ${this.type}`,
    ];
  }
}

/** A value that only goes up, such as requests served. Name it `..._total`. */
export class Counter extends Metric {
  readonly type = 'counter';

  inc(labels?: Labels, value = 1): void {
    if (Number.isNaN(value) || value < 0) {
      throw new Error(`Counter "${this.name}" can only increase.`);
    }
    this.entry(labels, () => 0).value += value;
  }

  /** Sets the total, mirroring a counter kept elsewhere. */
  set(value: number, labels?: Labels): void {
    this.entry(labels, () => 0).value = value;
  }

  get(labels?: Labels): number {
    return this.entry(labels, () => 0).value;
  }

  render(defaultLabels: Labels): string[] {
    return this.renderValues(defaultLabels);
  }
}

/** A value that goes up and down, such as requests in flight or queue length. */
export class Gauge extends Metric {
  readonly type = 'gauge';

  set(value: number, labels?: Labels): void {
    this.entry(labels, () => 0).value = value;
  }

  inc(labels?: Labels, value = 1): void {
    this.entry(labels, () => 0).value += value;
  }

  dec(labels?: Labels, value = 1): void {
    this.entry(labels, () => 0).value -= value;
  }

  get(labels?: Labels): number {
    return this.entry(labels, () => 0).value;
  }

  render(defaultLabels: Labels): string[] {
    return this.renderValues(defaultLabels);
  }
}

/** A histogram series: observations per bucket (the last for those above every bound), their sum and count. */
export interface HistogramValue {
  counts: number[];
  sum: number;
  count: number;
}

/** Default buckets, in seconds, suited to request durations. */
export const DEFAULT_BUCKETS: readonly number[] = [
  0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

export interface HistogramOptions extends MetricOptions<Histogram> {
  /** Upper bounds of the buckets, in the unit observed. */
  buckets?: readonly number[];
}

export interface Extremes {
  readonly min: number;
  readonly max: number;
}

export type ExtremesByLabels = ReadonlyMap<Labels, Extremes>;

let takeFrom: (histogram: Histogram) => ExtremesByLabels;

export function takeExtremes(histogram: Histogram): ExtremesByLabels {
  return takeFrom(histogram);
}

export function widest(one: Extremes | undefined, other: Extremes): Extremes {
  return one === undefined
    ? other
    : {
        min: Math.min(one.min, other.min),
        max: Math.max(one.max, other.max),
      };
}

/** The distribution of observed values, such as request durations in seconds. */
export class Histogram extends Metric<HistogramValue> {
  readonly type = 'histogram';
  readonly buckets: readonly number[];
  #extremes = new Map<Labels, Extremes>();

  static {
    takeFrom = (histogram) => {
      const taken = histogram.#extremes;
      histogram.#extremes = new Map();
      return taken;
    };
  }

  constructor(name: string, help: string, options: HistogramOptions = {}) {
    super(name, help, options);
    if (this.labelNames.includes('le')) {
      throw new Error(`Histogram "${name}" cannot use the label "le".`);
    }
    this.buckets = [...new Set(options.buckets ?? DEFAULT_BUCKETS)].sort(
      (a, b) => a - b,
    );
  }

  observe(value: number, labels?: Labels): void {
    const { labels: key, value: series } = this.entry(labels, () => ({
      counts: new Array<number>(this.buckets.length + 1).fill(0),
      sum: 0,
      count: 0,
    }));

    const { buckets } = this;
    let index = 0;
    while (index < buckets.length && value > buckets[index]) {
      index += 1;
    }
    series.counts[index] = series.counts[index] + 1;
    series.sum += value;
    series.count += 1;
    this.widen(key, value);
  }

  override reset(): void {
    super.reset();
    this.#extremes.clear();
  }

  override remove(labels: Labels): void {
    super.remove(labels);
    for (const known of this.#extremes.keys()) {
      if (hasLabels(known, labels)) {
        this.#extremes.delete(known);
      }
    }
  }

  private widen(key: Labels, value: number): void {
    const known = this.#extremes.get(key);
    if (known === undefined || value < known.min || value > known.max) {
      this.#extremes.set(key, widest(known, { min: value, max: value }));
    }
  }

  /** Starts timing; call the result to observe the elapsed seconds. */
  startTimer(labels?: Labels): (extra?: Labels) => number {
    const started = performance.now();
    return (extra) => {
      const seconds = (performance.now() - started) / 1000;
      this.observe(
        seconds,
        extra === undefined ? labels : { ...labels, ...extra },
      );
      return seconds;
    };
  }

  render(defaultLabels: Labels): string[] {
    const lines = this.header();
    for (const { labels, value } of this.series.values()) {
      let cumulative = 0;
      this.buckets.forEach((bound, index) => {
        cumulative += value.counts[index];
        lines.push(
          `${this.name}_bucket${formatLabels(defaultLabels, labels, formatValue(bound))} ${cumulative}`,
        );
      });
      lines.push(
        `${this.name}_bucket${formatLabels(defaultLabels, labels, '+Inf')} ${value.count}`,
      );
      lines.push(
        `${this.name}_sum${formatLabels(defaultLabels, labels)} ${formatValue(value.sum)}`,
      );
      lines.push(
        `${this.name}_count${formatLabels(defaultLabels, labels)} ${value.count}`,
      );
    }
    return lines;
  }
}

function hasLabels(labels: Labels, wanted: Labels): boolean {
  return Object.entries(wanted).every(
    ([name, value]) => String(labels[name]) === String(value),
  );
}

function formatLabels(defaults: Labels, labels: Labels, le?: string): string {
  const pairs: string[] = [];
  for (const [name, value] of Object.entries({ ...defaults, ...labels })) {
    pairs.push(`${name}="${escapeLabel(String(value))}"`);
  }
  if (le !== undefined) {
    pairs.push(`le="${le}"`);
  }
  return pairs.length === 0 ? '' : `{${pairs.join(',')}}`;
}

function formatValue(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  if (value === Number.POSITIVE_INFINITY) {
    return '+Inf';
  }
  if (value === Number.NEGATIVE_INFINITY) {
    return '-Inf';
  }
  return String(value);
}

function escapeLabel(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\n', '\\n')
    .replaceAll('"', '\\"');
}

function escapeHelp(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n');
}
