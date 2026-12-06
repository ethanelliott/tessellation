import type { Logger } from '../logging/logger.js';
import type { AttributeValue, FinishedSpan, SpanExporter } from './tracing.js';

export interface OtlpExporterOptions {
  /** Collector traces endpoint, such as `http://otel-collector:4318/v1/traces`. */
  url: string;
  /** Extra headers, such as an API key for a hosted backend. */
  headers?: Readonly<Record<string, string>>;
  /** `service.name` resource attribute. */
  serviceName: string;
  /** Send once this many spans are waiting. Defaults to 512. */
  batchSize?: number;
  /** Send waiting spans at least this often, in milliseconds. Defaults to 5000. */
  interval?: number;
  /** Drop spans beyond this many waiting (when the collector is down). Defaults to 4096. */
  maxQueue?: number;
  logger?: Logger;
}

/** OTLP status codes: unset 0, ok 1, error 2. */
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
  private queue: FinishedSpan[] = [];
  private readonly timer: NodeJS.Timeout;
  private sending: Promise<void> = Promise.resolve();

  constructor(private readonly options: OtlpExporterOptions) {
    this.timer = setInterval(
      () => void this.flush(),
      options.interval ?? 5000,
    ).unref();
  }

  export(span: FinishedSpan): void {
    if (this.queue.length >= (this.options.maxQueue ?? 4096)) {
      return;
    }
    this.queue.push(span);
    if (this.queue.length >= (this.options.batchSize ?? 512)) {
      void this.flush();
    }
  }

  /** Sends waiting spans; resolves once they are sent (or failed). */
  flush(): Promise<void> {
    if (this.queue.length === 0) {
      return this.sending;
    }
    const batch = this.queue;
    this.queue = [];
    this.sending = this.sending.then(() => this.send(batch));
    return this.sending;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }

  private async send(spans: FinishedSpan[]): Promise<void> {
    try {
      const response = await fetch(this.options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...this.options.headers,
        },
        body: JSON.stringify(this.payload(spans)),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        this.options.logger?.warn('Could not export spans', {
          status: response.status,
          spans: spans.length,
        });
      }
    } catch (error) {
      this.options.logger?.warn('Could not export spans', {
        err: error,
        spans: spans.length,
      });
    }
  }

  private payload(spans: FinishedSpan[]): unknown {
    return {
      resourceSpans: [
        {
          resource: {
            attributes: attributes({
              'service.name': this.options.serviceName,
            }),
          },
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
                attributes: attributes(span.attributes),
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
}

function nanos(milliseconds: number): string {
  return (BigInt(Math.round(milliseconds * 1000)) * 1000n).toString();
}

function attributes(
  values: Readonly<Record<string, AttributeValue>>,
): unknown[] {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value: attributeValue(value),
  }));
}

function attributeValue(value: AttributeValue): Record<string, unknown> {
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (typeof value === 'boolean') {
    return { boolValue: value };
  }
  return Number.isInteger(value)
    ? { intValue: String(value) }
    : { doubleValue: value };
}
