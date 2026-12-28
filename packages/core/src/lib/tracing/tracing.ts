import { AsyncContext } from '../context/async-context.js';
import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import { RECORDERS } from '../recording/recorder.js';
import { errorMessage } from '../util/errors.js';
import { CurrentFailureTrace } from './failure-trace.js';
import { randomHex } from './ids.js';

/** Identifies a span within a trace (W3C Trace Context). */
export interface SpanContext {
  /** 32 lower-case hex characters. */
  readonly traceId: string;
  /** 16 lower-case hex characters. */
  readonly spanId: string;
  /** Whether the trace is recorded and exported. */
  readonly sampled: boolean;
}

export type SpanKind =
  'internal' | 'server' | 'client' | 'producer' | 'consumer';
export type AttributeValue = string | number | boolean;

/** A span in progress. Its name, attributes and status can change until it ends. */
export interface Span extends SpanContext {
  name: string;
  readonly kind: SpanKind;
  readonly parentSpanId: string | undefined;
  /** Epoch milliseconds. */
  readonly startTime: number;
  readonly attributes: Record<string, AttributeValue>;
  status: 'unset' | 'ok' | 'error';
  statusMessage: string | undefined;
  setAttribute: (key: string, value: AttributeValue) => void;
}

/** A finished span, as given to exporters. */
export interface FinishedSpan extends Readonly<Omit<Span, 'setAttribute'>> {
  /** Epoch milliseconds. */
  readonly endTime: number;
}

/** Receives finished, sampled spans. */
export interface SpanExporter {
  export: (span: FinishedSpan) => void;
}

/** Span exporters, as multi providers. */
export const SPAN_EXPORTERS = new InjectionToken<SpanExporter[]>(
  'SPAN_EXPORTERS',
);

export const TRACING = new InjectionToken<{ sampleRate: number }>('TRACING');

/** The span the current code runs in. */
export const ActiveSpan = new AsyncContext<Span>('span');

const Untraced = new AsyncContext<true>('untraced');

/**
 * Runs `fn` without exporting the spans made in it, such as for a query that
 * polls a table every second. Services it calls are told not to record the
 * trace either.
 *
 * ```ts
 * await untraced(async () => inject(Outbox).sendPending());
 * ```
 */
export function untraced<R>(fn: () => R): R {
  return Untraced.run(true, fn);
}

interface SpanIds {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly sampled: boolean;
}

class SpanRecord implements Span {
  status: Span['status'] = 'unset';
  statusMessage: string | undefined;
  readonly attributes: Record<string, AttributeValue> = {};
  readonly startTime = Date.now();
  private readonly started = performance.now();

  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  sampled: boolean;

  constructor(
    public name: string,
    readonly kind: SpanKind,
    ids: SpanIds,
  ) {
    this.traceId = ids.traceId;
    this.spanId = ids.spanId;
    this.parentSpanId = ids.parentSpanId;
    this.sampled = ids.sampled;
  }

  setAttribute(key: string, value: AttributeValue): void {
    this.attributes[key] = value;
  }

  finish(): FinishedSpan {
    return {
      name: this.name,
      kind: this.kind,
      traceId: this.traceId,
      spanId: this.spanId,
      parentSpanId: this.parentSpanId,
      sampled: this.sampled,
      startTime: this.startTime,
      endTime: this.startTime + (performance.now() - this.started),
      attributes: { ...this.attributes },
      status: this.status,
      statusMessage: this.statusMessage,
    };
  }
}

export interface SpanOptions {
  kind?: SpanKind;
  attributes?: Record<string, AttributeValue>;
  /** Continue a trace from elsewhere, such as an incoming `traceparent`. */
  parent?: SpanContext | undefined;
}

/**
 * Creates spans; a no-op without `provideTracing()`.
 *
 * ```ts
 * await inject(Tracer).span('price order', (span) => price(lines));
 * ```
 */
export class Tracer {
  private readonly recorders = (
    inject(RECORDERS, { optional: true }) ?? []
  ).filter((recorder) => recorder?.span !== undefined);
  private readonly sampleRate =
    inject(TRACING, { optional: true })?.sampleRate ??
    (this.recorders.length > 0 ? 0 : undefined);
  private readonly exporters = inject(SPAN_EXPORTERS, { optional: true }) ?? [];
  private readonly log = inject(Logger).child('tracing');
  private readonly failing = new WeakSet<SpanExporter>();

  /** Whether tracing is on. */
  get enabled(): boolean {
    return this.sampleRate !== undefined;
  }

  /** Runs `fn` in a new span, which ends when `fn` returns or settles. */
  span<R>(name: string, fn: (span: Span) => R, options: SpanOptions = {}): R {
    const { sampleRate } = this;
    if (sampleRate === undefined) {
      return fn(noopSpan());
    }

    const parent = options.parent ?? ActiveSpan.get();
    const sampled =
      Untraced.get() !== true &&
      (parent?.sampled ?? Math.random() < sampleRate);
    const failureTrace = CurrentFailureTrace.get();
    const span = new SpanRecord(name, options.kind ?? 'internal', {
      traceId: parent?.traceId ?? randomHex(16),
      spanId: randomHex(8),
      parentSpanId: parent?.spanId,
      sampled: sampled && failureTrace === undefined,
    });
    failureTrace?.begin(span, sampled);
    if (options.attributes !== undefined) {
      Object.assign(span.attributes, options.attributes);
    }

    return ActiveSpan.run(span, () =>
      withLogFields({ traceId: span.traceId, spanId: span.spanId }, () => {
        let result: R;
        try {
          result = fn(span);
        } catch (error) {
          this.end(span, error);
          throw error;
        }
        if (result instanceof Promise) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- R is this promise's type; it settles the same way.
          return result.then(
            (value: unknown) => {
              this.end(span);
              return value;
            },
            (error: unknown) => {
              this.end(span, error);
              throw error;
            },
          ) as R;
        }
        this.end(span);
        return result;
      }),
    );
  }

  private end(span: SpanRecord, error?: unknown): void {
    if (error !== undefined) {
      span.status = 'error';
      span.statusMessage ??= errorMessage(error);
    }
    if (this.exporters.length === 0 && this.recorders.length === 0) {
      return;
    }
    const finished = span.finish();
    for (const recorder of this.recorders) {
      recorder?.span?.(finished);
    }
    for (const exported of spansToExport(finished)) {
      for (const exporter of this.exporters) {
        this.exportTo(exporter, exported);
      }
    }
  }

  private exportTo(exporter: SpanExporter, span: FinishedSpan): void {
    try {
      exporter.export(span);
    } catch (error) {
      if (!this.failing.has(exporter)) {
        this.failing.add(exporter);
        this.log.warn(
          'A span exporter failed; its later failures are not logged',
          { err: error },
        );
      }
    }
  }
}

function spansToExport(span: FinishedSpan): readonly FinishedSpan[] {
  const failureTrace = CurrentFailureTrace.get();
  if (failureTrace !== undefined && Untraced.get() !== true) {
    return failureTrace.end(span);
  }
  return span.sampled ? [span] : [];
}

export function dropSpan(span: Span): void {
  if (span instanceof SpanRecord) {
    span.sampled = false;
  }
}

function noopSpan(): Span {
  return {
    name: '',
    kind: 'internal',
    traceId: '00000000000000000000000000000000',
    spanId: '0000000000000000',
    parentSpanId: undefined,
    sampled: false,
    startTime: 0,
    attributes: {},
    status: 'unset',
    statusMessage: undefined,
    setAttribute: () => undefined,
  };
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** Parses a W3C `traceparent` header; undefined if absent or invalid. */
export function parseTraceparent(
  header: string | undefined,
): SpanContext | undefined {
  const match =
    header === undefined ? null : TRACEPARENT.exec(header.trim().toLowerCase());
  if (match === null) {
    return undefined;
  }
  const [, traceId = '', spanId = '', flags = '00'] = match;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) {
    return undefined;
  }
  return { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 };
}

/** Formats a span as a W3C `traceparent` header value. */
export function formatTraceparent(span: SpanContext): string {
  return `00-${span.traceId}-${span.spanId}-${span.sampled ? '01' : '00'}`;
}

/** The active span, if any. */
export function currentSpan(): Span | undefined {
  return ActiveSpan.get();
}

/** Headers continuing the current trace in an outgoing request. */
export function traceHeaders(): Record<string, string> {
  const span = ActiveSpan.get();
  if (span === undefined) {
    return {};
  }
  const { traceId, spanId } = span;
  const sampled = span.sampled && Untraced.get() !== true;
  return { traceparent: formatTraceparent({ traceId, spanId, sampled }) };
}
