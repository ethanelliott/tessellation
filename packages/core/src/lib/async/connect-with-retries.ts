import type { Logger } from '../logging/logger.js';
import { abortReason, pause } from '../util/timing.js';

const FIRST_DELAY = 200;
const LONGEST_DELAY = 3000;

export interface ConnectOptions {
  readonly to: string;
  readonly attempts: number;
  readonly log: Logger;
  readonly signal?: AbortSignal | undefined;
  readonly isFinal?: (error: unknown) => boolean;
}

export async function connectWithRetries(
  connect: () => Promise<object>,
  { to, attempts, log, signal, isFinal = () => false }: ConnectOptions,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const details = await untilAborted(connect, signal);
      log.info('Connected', { attempt, ...details });
      return;
    } catch (error) {
      if (signal?.aborted === true || isFinal(error)) {
        throw error;
      }
      if (attempt >= attempts) {
        throw new Error(`Could not connect to ${to}.`, { cause: error });
      }
      const delayMs = Math.min(FIRST_DELAY * 2 ** (attempt - 1), LONGEST_DELAY);
      log.warn('Could not connect; retrying', { attempt, delayMs, err: error });
      await pause(delayMs, signal);
    }
  }
}

async function untilAborted<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  signal?.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const abort = (): void => {
    reject(abortReason(signal));
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
