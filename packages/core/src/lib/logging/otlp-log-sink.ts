import { nanos, otlpAttributes, OtlpBatch, resource } from '../otlp/otlp.js';
import type { LogRecord } from './format.js';
import type { LogSink } from './logger.js';
import type { LogLevel } from './logging-config.js';

export interface OtlpLogSettings {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly level?: LogLevel | undefined;
  readonly serviceName?: string | undefined;
}

const SEVERITY: Record<LogLevel, number> = {
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
  fatal: 21,
};

const TRACE_ID = /^[\da-f]{32}$/;
const SPAN_ID = /^[\da-f]{16}$/;

export interface OtlpLogSink extends LogSink {
  readonly close: () => Promise<void>;
}

export function otlpLogSink(
  sink: LogSink,
  settings: OtlpLogSettings,
): OtlpLogSink {
  const floor = SEVERITY[settings.level ?? 'trace'];
  const serviceName = settings.serviceName ?? 'app';
  const batch = new OtlpBatch<LogRecord>({
    url: settings.url,
    headers: settings.headers,
    payload: (records) => payload(serviceName, records),
    failed: (reason, count) => {
      sink.write({
        time: new Date(),
        level: 'warn',
        logger: 'logging',
        message: 'Could not export log records',
        fields: { reason, records: count },
      });
    },
  });
  return {
    write: (record) => {
      sink.write(record);
      if (SEVERITY[record.level] >= floor) {
        batch.add(record);
      }
    },
    close: async () => batch[Symbol.asyncDispose](),
  };
}

function payload(serviceName: string, records: LogRecord[]): unknown {
  const byLogger = Map.groupBy(records, (record) => record.logger);
  return {
    resourceLogs: [
      {
        resource: resource(serviceName),
        scopeLogs: [...byLogger].map(([logger, scoped]) => ({
          scope: { name: logger === '' ? 'tessellation' : logger },
          logRecords: scoped.map(logRecord),
        })),
      },
    ],
  };
}

function logRecord(record: LogRecord): unknown {
  const { traceId, spanId, err, ...fields } = record.fields;
  return {
    timeUnixNano: nanos(record.time.getTime()),
    severityNumber: SEVERITY[record.level],
    severityText: record.level.toUpperCase(),
    body: { stringValue: record.message },
    attributes: otlpAttributes({ ...fields, ...exception(err) }),
    ...(typeof traceId === 'string' && TRACE_ID.test(traceId)
      ? { traceId }
      : {}),
    ...(typeof spanId === 'string' && SPAN_ID.test(spanId) ? { spanId } : {}),
  };
}

function exception(err: unknown): Record<string, unknown> {
  if (err === undefined) {
    return {};
  }
  if (!(err instanceof Error)) {
    return { err };
  }
  return {
    'exception.type': err.name,
    'exception.message': err.message,
    'exception.stacktrace': err.stack,
  };
}
