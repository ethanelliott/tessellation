import { errorMessage } from '../util/errors.js';
import { timerDelay } from '../util/timeout.js';
import type { ConnectionContext } from './connection.js';

interface AttemptOptions {
  readonly run: (context: ConnectionContext) => Promise<void>;
  readonly silentAfter: number | undefined;
  readonly stopping: AbortSignal;
  readonly onUp: () => void;
}

export interface FinishedAttempt {
  readonly error: Error;
  readonly upForMs: number | undefined;
  readonly runEnded: Promise<unknown>;
}

export async function attemptConnection({
  run,
  silentAfter,
  stopping,
  onUp,
}: AttemptOptions): Promise<FinishedAttempt> {
  const silence = watchForSilence(silentAfter);
  let upSince: number | undefined;
  let finished = false;
  const alive = (): void => {
    if (finished || stopping.aborted) {
      return;
    }
    silence.heard();
    if (upSince === undefined) {
      upSince = performance.now();
      onUp();
    }
  };

  const signal = AbortSignal.any([stopping, silence.signal]);
  const runEnded = run({ signal, up: alive, alive }).then(
    () => new Error('The connection ended.'),
    toError,
  );
  const error = await Promise.race([runEnded, silence.noticed]);
  finished = true;
  silence.stop();
  return {
    error,
    upForMs: upSince === undefined ? undefined : performance.now() - upSince,
    runEnded,
  };
}

interface SilenceWatch {
  readonly signal: AbortSignal;
  readonly noticed: Promise<Error>;
  readonly heard: () => void;
  readonly stop: () => void;
}

function watchForSilence(silentAfter: number | undefined): SilenceWatch {
  const silent = new AbortController();
  const { promise: noticed, resolve } = Promise.withResolvers<Error>();
  const timer =
    silentAfter === undefined
      ? undefined
      : setTimeout(() => {
          const error = new Error(
            `The connection was silent for ${silentAfter / 1000} seconds.`,
          );
          resolve(error);
          silent.abort(error);
        }, timerDelay(silentAfter));
  return {
    signal: silent.signal,
    noticed,
    heard: () => timer?.refresh(),
    stop: () => clearTimeout(timer),
  };
}

function toError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(errorMessage(error), { cause: error });
}
