import { hostname } from 'node:os';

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

/** The JSON line's shape: `pino`, or `classic` with ISO times and level names. */
export type JsonLogShape = 'pino' | 'classic';

const PINO_LEVELS: Readonly<Record<LogLevel, number>> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

const PROCESS = { pid: process.pid, hostname: hostname() };

/**
 * Formats a record as one line of JSON. The `pino` shape is the line pino
 * writes, so the same parsers, dashboards and log-based metrics read both:
 * `{"level":30,"time":1767323045006,"pid":1,"hostname":"web-1","name":"database","host":"db","msg":"Connected"}`.
 * The logger name goes under `name`, and a field that would overwrite one of
 * these keys is written with a `_` prefix.
 */
export function formatJson(
  record: LogRecord,
  shape: JsonLogShape = 'pino',
): string {
  const entry = shape === 'pino' ? pinoEntry(record) : classicEntry(record);
  return Object.values(record.fields).every((value) =>
    isPlainJson(value, PLAIN_BUDGET),
  )
    ? JSON.stringify(entry)
    : safeStringify(entry);
}

const PLAIN_BUDGET = 32;

function isPlainJson(value: unknown, budget: number): boolean {
  if (typeof value !== 'object' || value === null) {
    return typeof value !== 'bigint';
  }
  if (budget === 0 || value instanceof Error) {
    return false;
  }
  if (value instanceof Date) {
    return true;
  }
  const items: unknown[] = Array.isArray(value) ? value : Object.values(value);
  return (
    items.length <= budget &&
    items.every((item) => isPlainJson(item, budget - items.length))
  );
}

function pinoEntry(record: LogRecord): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    level: PINO_LEVELS[record.level],
    time: record.time.getTime(),
    ...PROCESS,
  };
  if (record.logger !== '') {
    entry['name'] = record.logger;
  }
  addFields(entry, record.fields, 'name', 'msg');
  entry['msg'] = record.message;
  return entry;
}

function classicEntry(record: LogRecord): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    time: record.time.toISOString(),
    level: record.level,
  };
  if (record.logger !== '') {
    entry['logger'] = record.logger;
  }
  entry['msg'] = record.message;
  addFields(entry, record.fields, 'logger');
  return entry;
}

function addFields(
  entry: Record<string, unknown>,
  fields: LogFields,
  ...reserved: string[]
): void {
  const taken = new Set([...Object.keys(entry), ...reserved]);
  for (const [key, value] of Object.entries(fields)) {
    entry[taken.has(key) ? `_${key}` : key] = value;
  }
}

export function escapeReserved(
  fields: LogFields,
  reserved: ReadonlySet<string>,
): LogFields {
  if (!Object.keys(fields).some((key) => reserved.has(key))) {
    return fields;
  }
  const escaped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    escaped[reserved.has(key) ? `_${key}` : key] = value;
  }
  return escaped;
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

/** Formats a record as readable text. */
export function formatPretty(
  record: LogRecord,
  options: { colors?: boolean } = {},
): string {
  const paint = (code: string, text: string): string =>
    options.colors === true ? `${code}${text}${RESET}` : text;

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

function safeStringify(value: unknown): string {
  const ancestors: object[] = [];
  const sources: unknown[] = [];

  return (
    stringify(value, function (this: unknown, _key, current: unknown) {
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
      const output =
        current instanceof Error ? serializeError(current) : current;
      ancestors.push(output);
      sources.push(current);
      return output;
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

function stringify(
  value: unknown,
  replacer: (this: unknown, key: string, value: unknown) => unknown,
): string | undefined {
  return JSON.stringify(value, replacer);
}
