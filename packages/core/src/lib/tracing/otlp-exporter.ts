import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import type { Logger } from '../logging/logger.js';
import { nanos, otlpAttributes, OtlpBatch, resource } from '../otlp/otlp.js';
import type { FinishedSpan, SpanExporter } from './tracing.js';

export interface OtlpExporterOptions {
  /** Collector traces endpoint, such as `http://otel-collector:4318/v1/traces`. */
  url: string;
  /** Extra headers, such as an API key for a hosted backend. */
  headers?: Readonly<Record<string, string>>;
  /** Resource attributes, such as `{ 'service.name': 'orders' }`. */
  resource: Readonly<Record<string, string>>;
  /** Send once this many spans are waiting. Defaults to 512. */
  batchSize?: number;
  /** Send waiting spans at least this often. Defaults to 5s. */
  interval?: Duration;
  /** Drop spans beyond this many waiting (when the collector is down). Defaults to 4096. */
  maxQueue?: number;
  logger?: Logger;
}

const STATUS_CODES = { unset: 0, ok: 1, error: 2 } as const;

const KINDS = {
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5,
} as const;

/** Sends spans in batches to an OpenTelemetry collector over OTLP/HTTP. */
export class OtlpExporter implements SpanExporter, AsyncDisposable {
  private readonly batch: OtlpBatch<FinishedSpan>;

  constructor(options: OtlpExporterOptions) {
    this.batch = new OtlpBatch({
      ...options,
      interval:
        options.interval === undefined
          ? undefined
          : toMilliseconds(options.interval, 'OtlpExporter interval'),
      payload: (spans) => payload(options.resource, spans),
      failed: (reason, count) =>
        options.logger?.warn('Could not export spans', {
          reason,
          spans: count,
        }),
    });
  }

  export(span: FinishedSpan): void {
    this.batch.add(span);
  }

  /** Sends waiting spans; resolves once they are sent (or failed). */
  async flush(): Promise<void> {
    return this.batch.flush();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.batch[Symbol.asyncDispose]();
  }
}

function payload(
  attributes: Readonly<Record<string, string>>,
  spans: FinishedSpan[],
): unknown {
  return {
    resourceSpans: [
      {
        resource: resource(attributes),
        scopeSpans: [
          {
            scope: { name: 'tessellation' },
            spans: spans.map((span) => ({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(span.parentSpanId === undefined
                ? {}
                : { parentSpanId: span.parentSpanId }),
              name: span.name,
              kind: KINDS[span.kind],
              startTimeUnixNano: nanos(span.startTime),
              endTimeUnixNano: nanos(span.endTime),
              attributes: otlpAttributes(span.attributes),
              status: {
                code: STATUS_CODES[span.status],
                ...(span.statusMessage === undefined
                  ? {}
                  : { message: span.statusMessage }),
              },
            })),
          },
        ],
      },
    ],
  };
}
