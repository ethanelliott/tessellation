import { parseDuration } from '../config/settings-schema.js';
import { errorMessage } from '../util/errors.js';

export function durationOption(
  value: number | string | undefined,
  name: string,
): number | undefined {
  if (value === undefined || value === Number.POSITIVE_INFINITY) {
    return value;
  }
  const ms = parseDuration(value);
  if (ms === undefined) {
    throw new TypeError(
      `Invalid ${name} ${JSON.stringify(value)}: use milliseconds or a duration such as "5s".`,
    );
  }
  return ms;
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
    }, ms);
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function abortReason(signal: AbortSignal | undefined): Error {
  try {
    signal?.throwIfAborted();
  } catch (error) {
    return error instanceof Error
      ? error
      : new Error(errorMessage(error), { cause: error });
  }
  return new Error('Aborted.');
}
