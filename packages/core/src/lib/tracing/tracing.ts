import { AsyncContext } from '../context/async-context.js';
import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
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
  setAttribute(key: string, value: AttributeValue): void;
}

/** A finished span, as given to exporters. */
export interface FinishedSpan extends Readonly<Omit<Span, 'setAttribute'>> {
  /** Epoch milliseconds. */
  readonly endTime: number;
}

/** Receives finished, sampled spans. */
export interface SpanExporter {
  export(span: FinishedSpan): void;
}

/** Span exporters, as multi providers. */
export const SPAN_EXPORTERS = new InjectionToken<SpanExporter[]>(
  'SPAN_EXPORTERS',
);

/** Tracing settings, provided by `provideTracing()`. Absent means tracing is off. */
export const TRACING = new InjectionToken<{ sampleRate: number }>('TRACING');

/** The span the current code runs in. */
export const ActiveSpan = new AsyncContext<Span>('span');

class SpanRecord implements Span {
  status: Span['status'] = 'unset';
  statusMessage: string | undefined;
  readonly attributes: Record<string, AttributeValue> = {};
  readonly startTime = Date.now();
  private readonly started = performance.now();

  constructor(
    public name: string,
    readonly kind: SpanKind,
    readonly traceId: string,
    readonly spanId: string,
    readonly parentSpanId: string | undefined,
    readonly sampled: boolean,
  ) {}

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
 * Creates spans. Provided in root; without `provideTracing()` it runs
 * functions without creating spans, so instrumented code costs nothing.
 *
 * ```ts
 * const total = await inject(Tracer).span('price order', async (span) => {
 *   span.setAttribute('order.lines', lines.length);
 *   return price(lines);
 * });
 * ```
 */
export class Tracer {
  private readonly settings = inject(TRACING, { optional: true });
  private readonly exporters = inject(SPAN_EXPORTERS, { optional: true }) ?? [];
  private readonly log = inject(Logger).child('tracing');
  /** Exporters whose failure was already logged, so a broken one logs once. */
  private readonly failing = new WeakSet<SpanExporter>();

  /** Whether tracing is on. */
  get enabled(): boolean {
    return this.settings !== null;
  }

  /**
   * Runs `fn` in a new span: a child of `options.parent`, else of the active
   * span, else the root of a new trace. The span ends when `fn` returns or
   * its promise settles, and fails if it throws. Logs inside carry
   * `traceId` and `spanId`.
   */
  span<R>(name: string, fn: (span: Span) => R, options: SpanOptions = {}): R {
    const { settings } = this;
    if (settings === null) {
      return fn(noopSpan());
    }

    const parent = options.parent ?? ActiveSpan.get();
    const span = new SpanRecord(
      name,
      options.kind ?? 'internal',
      parent?.traceId ?? randomHex(16),
      randomHex(8),
      parent?.spanId,
      parent?.sampled ?? Math.random() < settings.sampleRate,
    );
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
      span.statusMessage ??=
        error instanceof Error ? error.message : String(error);
    }
    if (span.sampled && this.exporters.length > 0) {
      const finished = span.finish();
      for (const exporter of this.exporters) {
        // An exporter's failure must not fail the work that was traced.
        try {
          exporter.export(finished);
        } catch (error) {
          if (!this.failing.has(exporter)) {
            this.failing.add(exporter);
            this.log.warn(
              'A span exporter failed; its later failures are not logged',
              {
                err: error,
              },
            );
          }
        }
      }
    }
  }
}

/**
 * A span that records nothing. A fresh one per call: callers may assign its
 * name or status, and that must not leak into other callers.
 */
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

/**
 * Headers continuing the current trace in an outgoing request:
 * `fetch(url, { headers: { ...traceHeaders() } })`.
 */
export function traceHeaders(): Record<string, string> {
  const span = ActiveSpan.get();
  return span === undefined ? {} : { traceparent: formatTraceparent(span) };
}
