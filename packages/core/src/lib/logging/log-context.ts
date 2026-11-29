import { AsyncLocalStorage } from 'node:async_hooks';

import type { LogFields } from './format.js';

const storage = new AsyncLocalStorage<LogFields>();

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
  const outer = storage.getStore();
  return storage.run(
    outer === undefined ? fields : { ...outer, ...fields },
    fn,
  );
}

/** The fields added by enclosing `withLogFields` calls, if any. */
export function currentLogFields(): LogFields | undefined {
  return storage.getStore();
}
