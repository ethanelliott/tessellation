import { AsyncLocalStorage } from 'node:async_hooks';

const signals = new AsyncLocalStorage<AbortSignal | undefined>();

/**
 * Runs `work` so that it ends early when `signal` aborts: the calls it makes
 * to Tessellation, from any service, follow the signal without being passed
 * it. They are then rejected with the signal's reason. That goes for
 * PostgreSQL and Oracle queries, requests of an `HttpClient`, `retry()`,
 * `concurrently()`, waiting for `Locks`, and `Threads`.
 * `Storage` and `Mailer` follow it too.
 *
 * ```ts
 * handler: ({ signal }) =>
 *   interruptible(signal, () => inject(Reports).yearly()),
 * ```
 *
 * It may end between any two calls. Put what has to happen together in a
 * transaction or in `uninterruptible()`. Pass `currentSignal()` to calls that
 * aren't Tessellation's.
 */
export async function interruptible<R>(
  signal: AbortSignal,
  work: () => R | Promise<R>,
): Promise<R> {
  const both = currentSignal(signal);
  both.throwIfAborted();
  return signals.run(both, async () => work());
}

/**
 * Runs `work` to its end, also inside `interruptible()`, for what must not
 * stop half way.
 *
 * ```ts
 * await uninterruptible(async () => {
 *   const charge = await payments.charge(order);
 *   await db.from(charges).insert(charge);
 * });
 * ```
 */
export function uninterruptible<R>(work: () => R): R {
  return signals.getStore() === undefined
    ? work()
    : signals.run(undefined, work);
}

/**
 * The signal of the `interruptible()` that this code runs in, if any. Given a
 * signal of your own, it is one that aborts with either.
 *
 * ```ts
 * await fetch(url, { signal: currentSignal() });
 * ```
 */
export function currentSignal(own: AbortSignal): AbortSignal;
export function currentSignal(own?: AbortSignal): AbortSignal | undefined;
export function currentSignal(own?: AbortSignal): AbortSignal | undefined {
  const around = signals.getStore();
  if (own === undefined || around === undefined || own === around) {
    return own ?? around;
  }
  return AbortSignal.any([own, around]);
}
