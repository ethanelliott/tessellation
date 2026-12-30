import { currentSignal } from './interruptible.js';

/** Options of `concurrently()`. */
export interface ConcurrentlyOptions {
  /** How many items to work on at the same time. */
  limit: number;
  /** Stops starting items, and aborts the signal that the work gets. */
  signal?: AbortSignal;
}

/**
 * Runs `work` for every item, no more than `limit` at a time, and resolves
 * the results in the order of the items. `items` can also be a stream of rows
 * or messages, which is then read no faster than the work goes.
 *
 * When one fails, no more are started and the `signal` of those running
 * aborts. Once they have ended, the first error is thrown.
 *
 * ```ts
 * const thumbnails = await concurrently(images, { limit: 4 }, (image, { signal }) =>
 *   resize(image, { signal }),
 * );
 * ```
 */
export async function concurrently<T, R>(
  items: Iterable<T> | AsyncIterable<T>,
  { limit, signal: own }: ConcurrentlyOptions,
  work: (
    item: T,
    context: { readonly index: number; readonly signal: AbortSignal },
  ) => Promise<R> | R,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(
      `concurrently() needs a limit of 1 or more, not ${limit}.`,
    );
  }
  const signal = currentSignal(own);
  signal?.throwIfAborted();
  const failed = new AbortController();
  const stop = eitherOf(failed.signal, signal);
  const results: R[] = [];
  const running = new Set<Promise<void>>();
  const start = (item: T, index: number): void => {
    const task = (async () => {
      try {
        results[index] = await work(item, { index, signal: stop });
      } catch (error) {
        failed.abort(error);
      }
    })();
    running.add(task);
    void task.then(() => running.delete(task));
  };

  try {
    let index = 0;
    for await (const item of items) {
      if (stop.aborted) {
        break;
      }
      start(item, index++);
      if (running.size >= limit) {
        await Promise.race(running);
      }
    }
  } catch (error) {
    failed.abort(error);
  }
  await Promise.all(running);
  stop.throwIfAborted();
  return results;
}

function eitherOf(
  signal: AbortSignal,
  other: AbortSignal | undefined,
): AbortSignal {
  return other === undefined ? signal : AbortSignal.any([signal, other]);
}
