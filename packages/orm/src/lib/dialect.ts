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

/** A column whose value a write returns. */
export interface ReturnedColumn<Q extends SqlFragment> {
  readonly name: string;
  readonly identifier: Q;
  readonly config: ColumnConfig;
}

/** Which of a query's rows to take. */
export interface RowSlice {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  /** Whether the rows are ordered by the distance to a vector. */
  readonly nearest?: boolean;
}

/** A row to insert, or to update where one like it exists. */
export interface UpsertQuery<Q extends SqlFragment> {
  readonly table: Q;
  readonly columns: readonly { readonly name: Q; readonly value: Q }[];
  /** The columns that tell whether the row exists. */
  readonly conflict: readonly Q[];
  /** Whether `assignments` set one of the `conflict` columns. */
  readonly setsConflict: boolean;
  /** Each a `name = value`, in which `excluded` has the row's values. */
  readonly assignments: readonly Q[];
  /** What an existing row has to meet to be updated. */
  readonly condition: Q | undefined;
}

/** How a database that has neither `on conflict` nor a plain `returning` writes rows, one per statement. */
export interface WriteDialect<Q extends SqlFragment> {
  /** Inserts a row that has only defaults. `column` is any of the table's. */
  insertDefaults: (table: Q, column: Q) => Q;
  upsert: (row: UpsertQuery<Q>) => Q;
  returning: (query: Q, columns: readonly ReturnedColumn<Q>[]) => Q;
  /** Reads a materialized view's rows again. */
  refresh: (view: Q, concurrently: boolean) => Q;
}

/** How a database writes queries and converts values. */
export interface QueryDialect<Q extends SqlFragment = SqlFragment> {
  readonly name: string;
  readonly sql: SqlTag<Q>;
  /** An expression for the time of a statement, whatever transaction it is in. */
  readonly now: string;
  /** What to use in place of `now` for a column, where that isn't right for its type. */
  nowFor?: (column: ColumnConfig) => string | undefined;
  /** What `limit` takes to mean no limit. */
  readonly noLimit: string;
  /** What `limit` takes for this many rows. Defaults to a parameter. */
  limit?: (rows: number) => Q;
  /** Takes some of a query's rows, where the database has no `limit`. */
  slice?: (query: Q, rows: RowSlice) => Q;
  /** Writes rows, where the database has no `on conflict`. Needs an `Executor` with `writeRows()`. */
  readonly writes?: WriteDialect<Q>;
  /** Reads a sum, minimum or maximum of a column without losing digits, where the driver would. */
  exactNumber?: (column: ColumnConfig, expression: Q) => Q;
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
  /**
   * An expression that is 0 where a column holds `value`, already converted
   * by `toDriver`, for columns the database can't compare with `=`.
   */
  difference?: (column: ColumnConfig, name: Q, value: unknown) => Q | undefined;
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
  /**
   * Runs statements that write one row each, of the same shape, all or none
   * of them. With `ignoring`, skips the rows that another has the values of,
   * in its `conflict` columns or in any unique ones.
   */
  writeRows?: (
    queries: readonly Q[],
    ignoring?: { readonly conflict: readonly string[] | undefined },
  ) => Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  /** Whether the running code is in a transaction, where the database can tell. */
  readonly inTransaction?: boolean;
  /** Runs `fn` in a transaction, joining the one already open if any. */
  transaction?: <R>(fn: () => Promise<R>) => Promise<R>;
}
