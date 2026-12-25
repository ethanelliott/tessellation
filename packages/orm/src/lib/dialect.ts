import type { ColumnConfig } from './columns.js';

/** How two lists compare: the first holds all of the second, or any of it. */
export type ListOperator = 'contains' | 'overlaps';

/** A parameterized query, as a database package's `sql` builds it. */
export interface SqlFragment {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** A database package's `sql` template tag and its helpers. */
export interface SqlTag<Q extends SqlFragment> {
  (strings: TemplateStringsArray, ...values: unknown[]): Q;
  identifier: (name: string) => Q;
  join: (fragments: readonly Q[], separator?: Q) => Q;
  unsafe: (text: string) => Q;
}

/** What someone searched for, and in which language. */
export interface TextSearch {
  readonly text: string;
  readonly language: string;
}

/** Whether a row matches a search, and a number that is higher the better it does. */
export interface SearchTerms<Q extends SqlFragment> {
  readonly matches: Q;
  readonly rank: Q;
}

/** Encrypts the values of `encrypted()` columns: `Encryption` from `@tessellation/core`. */
export interface TextEncryption {
  encrypt: (text: string, purpose: string) => string;
  decrypt: (encrypted: string, purpose: string) => string;
}

/** What a value within a JSON column is compared as. `any` is for null, which is also what a missing key has. */
export type JsonType = 'string' | 'number' | 'boolean' | 'any';

/** A value within a JSON column: the keys that lead to it, none for all of it. */
export interface JsonPlace<Q extends SqlFragment> {
  readonly column: Q;
  readonly path: readonly string[];
}

/** How a database writes queries and converts values. */
export interface QueryDialect<Q extends SqlFragment = SqlFragment> {
  readonly name: string;
  readonly sql: SqlTag<Q>;
  /** What `limit` takes to mean no limit. */
  readonly noLimit: string;
  /** What `limit` takes for this many rows. Defaults to a parameter. */
  limit?: (rows: number) => Q;
  /** The most parameters one statement may have. Defaults to no maximum. */
  readonly maxParameters?: number;
  /** Whether `for update` can lock rows. Defaults to true; where false, `forUpdate` relies on the transaction's own lock. */
  readonly rowLocks?: boolean;
  /** A value as the driver should receive it. */
  toDriver: (column: ColumnConfig, value: unknown) => unknown;
  /** A value as the driver returned it, as the row type has it. */
  fromDriver: (column: ColumnConfig, value: unknown) => unknown;
  /** What `encrypted()` columns use. Without it they can't be read or written. */
  readonly encryption?: TextEncryption | undefined;
  /** Compares an array column with a list already converted by `toDriver`. */
  compareLists: (operator: ListOperator, column: Q, list: unknown) => Q;
  /** An expression for a value within a JSON column, null when it is not a `type`. */
  jsonValue: (place: JsonPlace<Q>, type: JsonType) => Q;
  /** Compares a list within a JSON column with `values`. */
  compareJsonLists: (
    operator: ListOperator,
    place: JsonPlace<Q>,
    values: readonly unknown[],
  ) => Q;
  /** Compares text columns, the most telling first, with what someone searched for. */
  search: (columns: readonly Q[], search: TextSearch) => SearchTerms<Q>;
  /** How far a vector column's values are from `to`, already converted by `toDriver`. */
  distance: (column: ColumnConfig, name: Q, to: unknown) => Q;
  /** How many of the units a column is stored in make one, where averages are of those units. */
  averageUnits?: (column: ColumnConfig) => number;
  /**
   * What converts a column's values that are not null, or undefined where the
   * driver's values are already right: `fromDriver`, decided once per column
   * rather than once per value.
   */
  decoder?: (column: ColumnConfig) => ((value: unknown) => unknown) | undefined;
  /**
   * An expression for a column's value as ISO 8601 text, for `page()` cursors,
   * when `fromDriver` loses some of its precision.
   */
  preciseColumn?: (column: ColumnConfig, name: Q) => Q | undefined;
}

/** How `batches()` reads a query's rows. */
export interface BatchOptions<R> {
  readonly size: number;
  readonly read: (
    rows: readonly Record<string, unknown>[],
  ) => R[] | Promise<R[]>;
}

/** Runs queries: a database package's `Database`. */
export interface Executor<Q extends SqlFragment = SqlFragment> {
  query: (query: Q) => Promise<{
    readonly rows: readonly Record<string, unknown>[];
    readonly rowCount: number;
  }>;
  /**
   * Runs a query and yields what `read` makes of its rows, `size` rows at a
   * time. Queries `read` makes see the same transaction.
   */
  batches?: <R>(
    query: Q,
    options: BatchOptions<R>,
  ) => AsyncGenerator<R[], void, undefined>;
  /** Whether the running code is in a transaction, where the database can tell. */
  readonly inTransaction?: boolean;
  /** Runs `fn` in a transaction, joining the one already open if any. */
  transaction?: <R>(fn: () => Promise<R>) => Promise<R>;
}
