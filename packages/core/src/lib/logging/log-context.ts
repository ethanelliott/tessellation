import { AsyncLocalStorage } from 'node:async_hooks';

import type { LogFields } from './format.js';

const storage = new AsyncLocalStorage<Record<string, unknown>>();

/**
 * Runs `fn` with `fields` added to every record logged inside it, across awaits.
 *
 * ```ts
 * await withLogFields({ jobId }, () => processJob(job));
 * ```
 */
export function withLogFields<R>(fields: LogFields, fn: () => R): R {
  return storage.run({ ...storage.getStore(), ...fields }, fn);
}

/** Adds fields to the current `withLogFields` scope. Returns false outside one. */
export function addLogFields(fields: LogFields): boolean {
  const current = storage.getStore();
  if (current === undefined) {
    return false;
  }
  Object.assign(current, fields);
  return true;
}

/** The fields added by enclosing `withLogFields` calls, if any. */
export function currentLogFields(): LogFields | undefined {
  return storage.getStore();
}
