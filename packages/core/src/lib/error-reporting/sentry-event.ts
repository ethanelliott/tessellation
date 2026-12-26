import { hostname } from 'node:os';
import { inspect } from 'node:util';

import type { LogRecord } from '../logging/format.js';
import type { LogLevel } from '../logging/logging-config.js';
import type { ErrorReport } from './error-report.js';
import { stackFrames } from './stack-frames.js';

const LEVELS: Readonly<Record<LogLevel, string>> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  warn: 'warning',
  error: 'error',
  fatal: 'fatal',
};

const MOST_CAUSES = 10;

export function sentryEvent({
  id,
  record,
  before,
  environment,
  release,
}: ErrorReport): object {
  const { err, traceId, spanId, method, route, ...fields } = record.fields;
  const named = typeof route === 'string' && typeof method === 'string';
  return {
    event_id: id,
    timestamp: record.time.getTime() / 1000,
    platform: 'node',
    level: LEVELS[record.level],
    logger: record.logger,
    server_name: hostname(),
    environment,
    release,
    transaction: named ? `${method} ${route}` : undefined,
    logentry: { formatted: record.message },
    exception:
      err === undefined ? undefined : { values: causesOf(err).map(exception) },
    breadcrumbs: { values: before.map(breadcrumb) },
    contexts: {
      runtime: { name: 'node', version: process.version },
      trace:
        typeof traceId === 'string' && typeof spanId === 'string'
          ? { trace_id: traceId, span_id: spanId }
          : undefined,
    },
    extra: { ...fields, method, route },
  };
}

function causesOf(thrown: unknown): unknown[] {
  const causes = [thrown];
  let current = thrown;
  while (
    current instanceof Error &&
    current.cause !== undefined &&
    causes.length < MOST_CAUSES
  ) {
    current = current.cause;
    causes.unshift(current);
  }
  return causes;
}

function exception(thrown: unknown): object {
  if (!(thrown instanceof Error)) {
    return { type: 'Error', value: textOf(thrown) };
  }
  const { name, message, stack } = thrown;
  return {
    type: name,
    value: message,
    stacktrace:
      stack === undefined
        ? undefined
        : { frames: stackFrames(afterMessage(stack, message)) },
  };
}

function afterMessage(stack: string, message: string): string {
  const start = stack.indexOf(message);
  return start === -1 ? stack : stack.slice(start + message.length);
}

function textOf(thrown: unknown): string {
  return typeof thrown === 'string' ? thrown : inspect(thrown, { depth: 3 });
}

function breadcrumb({
  time,
  level,
  logger,
  message,
  fields,
}: LogRecord): object {
  const { err, ...data } = fields;
  return {
    timestamp: time.getTime() / 1000,
    category: logger,
    level: LEVELS[level],
    message: err instanceof Error ? `${message}: ${err.message}` : message,
    data,
  };
}
