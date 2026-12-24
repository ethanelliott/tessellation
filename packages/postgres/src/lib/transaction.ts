import type pg from 'pg';

export const ABORTED = '25P02';
export const RETRYABLE = new Set(['40001', '40P01']);

export function sqlState(error: unknown): string | undefined {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export interface Transaction {
  readonly client: pg.PoolClient;
  readonly savepoints: { count: number };
  lock: Promise<void>;
  done: boolean;
  readonly afterCommit: (() => unknown)[];
  failure?: unknown;
}

export function transactionOn(
  client: pg.PoolClient,
  savepoints = { count: 0 },
): Transaction {
  return {
    client,
    savepoints,
    lock: Promise.resolve(),
    done: false,
    afterCommit: [],
  };
}
