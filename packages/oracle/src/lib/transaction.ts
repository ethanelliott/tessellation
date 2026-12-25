import type { TransactionState } from '@tessellation/orm/dialect';
import type oracledb from 'oracledb';

export type IsolationLevel = 'read committed' | 'serializable';

export interface TransactionOptions {
  isolation?: IsolationLevel;
  /** Reads what was committed when it began, and refuses to write. */
  readOnly?: boolean;
  /**
   * Times to rerun the transaction after a serialization failure or deadlock.
   * Defaults to `oracle.transactionRetries`.
   */
  retries?: number;
}

export interface Transaction extends TransactionState {
  readonly connection: oracledb.Connection;
}

export function transactionOn(
  connection: oracledb.Connection,
  savepoints = { count: 0 },
): Transaction {
  return {
    connection,
    savepoints,
    lock: Promise.resolve(),
    done: false,
    afterCommit: [],
  };
}

export function transactionMode({
  isolation,
  readOnly,
}: TransactionOptions): string | undefined {
  if (readOnly === true) {
    if (isolation !== undefined) {
      throw new TypeError(
        'A readOnly transaction takes no isolation: it reads what was committed when it began.',
      );
    }
    return 'set transaction read only';
  }
  switch (isolation) {
    case undefined:
      return undefined;
    case 'read committed':
    case 'serializable':
      return `set transaction isolation level ${isolation}`;
    default:
      throw new TypeError(
        `Oracle has read committed and serializable transactions, not ${String(isolation)}.`,
      );
  }
}

const COMMITS =
  /^\s*(?:create(?!\s+private\b)|alter(?!\s+session\b)|drop|truncate|grant|revoke|comment|rename|purge|analyze|purge|analyze|begin\s+dbms_mview)\b/i;

export function commitsAnyway(text: string): boolean {
  return COMMITS.test(text);
}
