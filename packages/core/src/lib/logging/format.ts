import type { LogLevel } from './logging-config.js';

/** Extra data attached to a log entry. */
export type LogFields = Readonly<Record<string, unknown>>;

/** A single log entry, as passed to a `LogSink`. */
export interface LogRecord {
  readonly time: Date;
  readonly level: LogLevel;
  /** Dotted logger name, such as `database.pool`; empty for the root logger. */
  readonly logger: string;
  readonly message: string;
  /** The logger's bindings merged with the call's fields. */
  readonly fields: LogFields;
}

const RESERVED = new Set(['time', 'level', 'logger', 'msg']);

/**
 * Formats a record as one line of JSON: `time`, `level`, `logger` and `msg`
 * first, then the fields. A field with a reserved name is prefixed with `_`.
 * Errors are expanded with their stack and cause, and circular references
 * are replaced with `"[Circular]"`.
 */
export function formatJson(record: LogRecord): string {
  const entry: Record<string, unknown> = {
    time: record.time.toISOString(),
    level: record.level,
  };
  if (record.logger !== '') {
    entry['logger'] = record.logger;
  }
  entry['msg'] = record.message;

  for (const [key, value] of Object.entries(record.fields)) {
    entry[RESERVED.has(key) ? `_${key}` : key] = value;
  }

  return safeStringify(entry);
}

const COLORS: Record<LogLevel, string> = {
  trace: '\x1b[90m',
  debug: '\x1b[36m',
  info: '\x1b[32m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  fatal: '\x1b[35m',
};
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/**
 * Formats a record for people: time, level, logger, message, then fields as
 * `key=value`. Error stacks follow on their own lines.
 */
export function formatPretty(
  record: LogRecord,
  options: { colors?: boolean } = {},
): string {
  const paint = (code: string, text: string): string =>
    options.colors ? `${code}${text}${RESET}` : text;

  const time = record.time.toTimeString().slice(0, 8);
  const millis = String(record.time.getMilliseconds()).padStart(3, '0');
  const parts = [
    paint(DIM, `${time}.${millis}`),
    paint(COLORS[record.level], record.level.toUpperCase().padEnd(5)),
  ];
  if (record.logger !== '') {
    parts.push(paint(DIM, `[${record.logger}]`));
  }
  parts.push(record.message);

  const stacks: string[] = [];
  for (const [key, value] of Object.entries(record.fields)) {
    if (value instanceof Error) {
      parts.push(paint(DIM, `${key}=`) + safeStringify(value.message));
      stacks.push(indent(errorDetail(value)));
    } else {
      parts.push(paint(DIM, `${key}=`) + safeStringify(value));
    }
  }

  return [parts.join(' '), ...stacks].join('\n');
}

function errorDetail(error: Error, seen = new Set<Error>()): string {
  seen.add(error);
  let detail = error.stack ?? `${error.name}: ${error.message}`;
  if (error.cause instanceof Error) {
    detail += seen.has(error.cause)
      ? '\nCaused by: [Circular]'
      : `\nCaused by: ${errorDetail(error.cause, seen)}`;
  }
  return detail;
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
}

/** JSON.stringify that handles errors, bigints and circular references. */
export function safeStringify(value: unknown): string {
  // The chain of objects being serialized, as JSON.stringify sees them, and
  // the values they came from (an error is replaced by a plain copy, so its
  // copy and the error itself both mark it as an ancestor).
  const ancestors: object[] = [];
  const sources: unknown[] = [];

  return (
    JSON.stringify(value, function (this: unknown, _key, current: unknown) {
      while (ancestors.length > 0 && ancestors.at(-1) !== this) {
        ancestors.pop();
        sources.pop();
      }

      if (typeof current === 'bigint') {
        return current.toString();
      }
      if (typeof current !== 'object' || current === null) {
        return current;
      }
      if (ancestors.includes(current) || sources.includes(current)) {
        return '[Circular]';
      }
      const source = current;
      if (current instanceof Error) {
        current = serializeError(current);
      }
      ancestors.push(current as object);
      sources.push(source);
      return current;
    }) ?? 'undefined'
  );
}

function serializeError(error: Error): Record<string, unknown> {
  const serialized: Record<string, unknown> = {
    type: error.name,
    message: error.message,
  };
  for (const [key, value] of Object.entries(error)) {
    serialized[key] = value;
  }
  if (error.stack !== undefined) {
    serialized['stack'] = error.stack;
  }
  if (error.cause !== undefined) {
    serialized['cause'] = error.cause;
  }
  if (error instanceof AggregateError) {
    serialized['errors'] = error.errors;
  }
  return serialized;
}
