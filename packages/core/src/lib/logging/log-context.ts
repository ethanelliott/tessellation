import { AsyncLocalStorage } from 'node:async_hooks';

import type { LogFields } from './format.js';

const storage = new AsyncLocalStorage<Record<string, unknown>>();

/**
 * Runs `fn` with `fields` added to every record logged inside it, including
 * after `await`s and in callbacks it schedules. Nested calls add to the
 * outer fields. The HTTP layer uses it to tag a request's logs with its id.
 *
 * ```ts
 * await withLogFields({ jobId }, () => processJob(job));
 * ```
 */
export function withLogFields<R>(fields: LogFields, fn: () => R): R {
  // Always a fresh object, so addLogFields() changes only this scope.
  return storage.run({ ...storage.getStore(), ...fields }, fn);
}

/**
 * Adds fields to the current `withLogFields` scope, so they appear on every
 * later record in it, including ones logged by the code that started the
 * scope (such as the HTTP access log, after authentication identified the
 * user). Returns false when there is no scope to add to.
 */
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
