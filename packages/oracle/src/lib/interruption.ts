import {
  currentSignal,
  type Logger,
  uninterruptible,
} from '@tessellation/core';
import { untilAborted } from '@tessellation/core/integration';
import type oracledb from 'oracledb';

const turns = new WeakMap<oracledb.Connection, Promise<unknown>>();

export async function connectWith(
  open: () => Promise<oracledb.Connection>,
): Promise<oracledb.Connection> {
  const signal = currentSignal();
  signal?.throwIfAborted();
  const connecting = open();
  try {
    return await untilAborted(() => connecting, signal);
  } catch (error) {
    void closeOnceOpen(connecting);
    throw error;
  }
}

async function closeOnceOpen(
  connecting: Promise<oracledb.Connection>,
): Promise<void> {
  await Promise.allSettled([connecting.then((opened) => opened.close())]);
}

export async function inTurn<R>(
  connection: oracledb.Connection,
  call: () => Promise<R>,
): Promise<R> {
  const signal = currentSignal();
  signal?.throwIfAborted();
  const running = callAfter(turns.get(connection), () =>
    signal === undefined ? call() : breakable(connection, call, signal),
  );
  turns.set(connection, Promise.allSettled([running]));
  return untilAborted(() => running, signal);
}

async function callAfter<R>(
  previous: Promise<unknown> | undefined,
  call: () => Promise<R>,
): Promise<R> {
  await previous;
  return call();
}

async function breakable<R>(
  connection: oracledb.Connection,
  call: () => Promise<R>,
  signal: AbortSignal,
): Promise<R> {
  signal.throwIfAborted();
  let breaking: Promise<unknown> | undefined;
  const abort = (): void => {
    breaking = Promise.allSettled([connection.break()]);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await call();
  } finally {
    signal.removeEventListener('abort', abort);
    if (breaking !== undefined) {
      await breaking;
      await absorbBreak(connection);
    }
  }
}

async function absorbBreak(connection: oracledb.Connection): Promise<void> {
  await Promise.allSettled([connection.ping()]);
}

export async function commit(connection: oracledb.Connection): Promise<void> {
  await uninterruptible(() => inTurn(connection, () => connection.commit()));
}

export async function committing<R>(
  connection: oracledb.Connection,
  run: (autoCommit: boolean) => Promise<R>,
): Promise<R> {
  if (currentSignal() === undefined) {
    return run(true);
  }
  const result = await inTurn(connection, () => run(false));
  if (connection.transactionInProgress === true) {
    await commit(connection);
  }
  return result;
}

export async function cleanUp(
  work: () => Promise<void>,
  log: Logger,
): Promise<void> {
  const cleaning = uninterruptible(work);
  if (currentSignal()?.aborted === true) {
    void logged(cleaning, log);
    return;
  }
  await cleaning;
}

async function logged(cleaning: Promise<void>, log: Logger): Promise<void> {
  try {
    await cleaning;
  } catch (error) {
    log.warn('Could not clean up after an interrupted query', { err: error });
  }
}

export function wasInterrupted(error: unknown): boolean {
  const signal = currentSignal();
  return signal?.aborted === true && signal.reason === error;
}
