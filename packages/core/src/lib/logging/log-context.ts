import { AsyncContext } from '../context/async-context.js';
import type { LogFields } from './format.js';

const LogFieldsContext = new AsyncContext<Record<string, unknown>>(
  'log fields',
);

/**
 * Runs `fn` with `fields` added to every record logged inside it, across awaits.
 *
 * ```ts
 * await withLogFields({ jobId }, () => processJob(job));
 * ```
 */
export function withLogFields<R>(fields: LogFields, fn: () => R): R {
  return LogFieldsContext.run({ ...LogFieldsContext.get(), ...fields }, fn);
}

/** Adds fields to the current `withLogFields` scope. Returns false outside one. */
export function addLogFields(fields: LogFields): boolean {
  const current = LogFieldsContext.get();
  if (current === undefined) {
    return false;
  }
  Object.assign(current, fields);
  return true;
}

/** The fields added by enclosing `withLogFields` calls, if any. */
export function currentLogFields(): LogFields | undefined {
  return LogFieldsContext.get();
}
