import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { errorMessage } from '../util/errors.js';
import { timerDelay } from '../util/timeout.js';

export function durationOption(
  value: Duration | undefined,
  name: string,
): number | undefined {
  return value === undefined ? undefined : toMilliseconds(value, name);
}

export function backoff(
  attempt: number,
  base: number,
  ceiling: number,
): number {
  const limit = Math.min(ceiling, base * 2 ** attempt);
  return limit / 2 + (Math.random() * limit) / 2;
}

export async function pause(
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, timerDelay(ms));
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function abortReason(signal: AbortSignal | undefined): Error {
  try {
    signal?.throwIfAborted();
  } catch (error) {
    return error instanceof Error
      ? error
      : new Error(errorMessage(error), { cause: error });
  }
  return new Error('Aborted.');
}
