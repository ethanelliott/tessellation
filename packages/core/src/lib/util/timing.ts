import { errorMessage } from './errors.js';
import { timerDelay } from './timeout.js';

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

export async function untilAborted<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) {
    return work();
  }
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const abort = (): void => {
    reject(abortReason(signal));
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function isAbortOf(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted || !(error instanceof Error)) {
    return false;
  }
  return (
    error === signal.reason ||
    error.name === 'AbortError' ||
    isAbortOf(error.cause, signal)
  );
}
