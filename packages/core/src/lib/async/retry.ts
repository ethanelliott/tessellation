import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { backoff, pause } from '../util/timing.js';
import { currentSignal } from './interruptible.js';

/** Options of `retry()`. */
export interface RetryPolicy {
  /** How many times to run the work at most. Defaults to 3. */
  attempts?: number;
  /** The pause after the first failure. It doubles after each one that follows, and varies a little. Defaults to 200ms. */
  delay?: Duration;
  /** The longest pause. Defaults to 10s. */
  maxDelay?: Duration;
  /** Whether to try again after an error. Defaults to after any. */
  when?: (error: unknown) => boolean;
  /** Stops trying. The work gets it too. */
  signal?: AbortSignal;
}

/** What `retry()` tells the work it runs. */
export interface RetryAttempt {
  /** 1 for the first. */
  readonly attempt: number;
  readonly signal: AbortSignal | undefined;
}

/**
 * Runs `work` until it succeeds, with a growing pause between attempts, and
 * throws its last error. Work that may have had an effect before it failed
 * has to be safe to repeat. Requests of an `HttpClient` are retried already.
 *
 * ```ts
 * const page = await retry(({ signal }) => browser.open(url, { signal }), {
 *   attempts: 5,
 *   when: (error) => error instanceof ConnectionError,
 * });
 * ```
 */
export async function retry<T>(
  work: (attempt: RetryAttempt) => Promise<T> | T,
  options: RetryPolicy = {},
): Promise<T> {
  const { attempts = 3, when = () => true } = options;
  const signal = currentSignal(options.signal);
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError(
      `retry() needs attempts of 1 or more, not ${attempts}.`,
    );
  }
  const delay = toMilliseconds(options.delay ?? 200, 'retry() delay');
  const longest = toMilliseconds(options.maxDelay ?? '10s', 'retry() maxDelay');

  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await work({ attempt, signal });
    } catch (error) {
      if (attempt >= attempts || signal?.aborted === true || !when(error)) {
        throw error;
      }
    }
    await pause(backoff(attempt - 1, delay, longest), signal);
  }
}
