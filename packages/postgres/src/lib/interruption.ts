import { currentSignal } from '@tessellation/core';
import { untilAborted } from '@tessellation/core/integration';
import pg from 'pg';

import { sendCancel } from './cancel-request.js';
import { ABORTED, sqlState } from './transaction.js';

const CANCELLED = '57014';
const ATTEMPTS = 5;
const WAIT_MS = 1000;

const cancelling = new WeakMap<pg.PoolClient, Promise<void>>();

export async function connectTo(pool: pg.Pool): Promise<pg.PoolClient> {
  const signal = currentSignal();
  signal?.throwIfAborted();
  const connecting = pool.connect();
  try {
    return await untilAborted(() => connecting, signal);
  } catch (error) {
    void releaseOnceOpen(connecting);
    throw error;
  }
}

async function releaseOnceOpen(
  connecting: Promise<pg.PoolClient>,
): Promise<void> {
  const [opened] = await Promise.allSettled([connecting]);
  if (opened.status === 'fulfilled') {
    opened.value.release();
  }
}

export async function queryPool(
  pool: pg.Pool,
  statement: pg.QueryConfig,
): Promise<pg.QueryResult> {
  if (currentSignal() === undefined) {
    return pool.query(statement);
  }
  const client = await connectTo(pool);
  return releasing(client, async () => queryClient(client, statement));
}

export async function releasing<R>(
  client: pg.PoolClient,
  work: () => Promise<R>,
): Promise<R> {
  let failed = true;
  try {
    const result = await work();
    failed = false;
    return result;
  } catch (error) {
    failed = !wasInterrupted(error);
    throw error;
  } finally {
    client.release(failed);
  }
}

export async function queryClient(
  client: pg.PoolClient,
  statement: pg.QueryConfig,
): Promise<pg.QueryResult> {
  await cancelling.get(client);
  const signal = currentSignal();
  signal?.throwIfAborted();
  const running = client.query(statement);
  if (signal === undefined) {
    return running;
  }
  const abort = (): void => {
    cancel(client, running);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await running;
  } catch (error) {
    if (stoppedByCancel(error)) {
      signal.throwIfAborted();
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    await cancelling.get(client);
  }
}

export function wasInterrupted(error: unknown): boolean {
  const signal = currentSignal();
  return signal?.aborted === true && signal.reason === error;
}

function stoppedByCancel(error: unknown): boolean {
  const state = sqlState(error);
  return (
    state === CANCELLED ||
    state === ABORTED ||
    !(error instanceof pg.DatabaseError)
  );
}

function cancel(client: pg.PoolClient, running: Promise<unknown>): void {
  if (!cancelling.has(client)) {
    cancelling.set(
      client,
      cancelUntilDone(client, running).finally(() => {
        cancelling.delete(client);
      }),
    );
  }
}

async function cancelUntilDone(
  client: pg.PoolClient,
  running: Promise<unknown>,
): Promise<void> {
  const ended = Promise.allSettled([running]).then(() => true);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (!(await sendCancel(client))) {
      break;
    }
    if (await within(WAIT_MS, ended)) {
      return;
    }
  }
  if (!(await within(0, ended))) {
    await client.end();
  }
}

async function within(ms: number, ended: Promise<boolean>): Promise<boolean> {
  const { promise: waited, resolve } = Promise.withResolvers<false>();
  const timer = setTimeout(resolve, ms, false);
  const inTime = await Promise.race([ended, waited]);
  clearTimeout(timer);
  return inTime;
}
