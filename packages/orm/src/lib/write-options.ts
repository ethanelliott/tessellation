import type { KeyOf } from './find-options.js';
import type { AnyTable, Row } from './table.js';

type NumericKey<T extends AnyTable> = {
  [K in KeyOf<T>]: NonNullable<Row<T>[K]> extends number | bigint | string
    ? K
    : never;
}[KeyOf<T>];

type Amount<V> = V extends bigint
  ? bigint
  : V extends string
    ? `${number}`
    : number;

/** Amounts to add to numeric columns, negative to subtract. A decimal column takes text. */
export type Increments<T extends AnyTable> = {
  [K in NumericKey<T>]?: Amount<NonNullable<Row<T>[K]>>;
};

/** Which columns of the rows a write returns. */
export interface WriteOptions<
  T extends AnyTable,
  S extends keyof Row<T> = never,
> {
  /**
   * Columns to return, leaving the others out of each row, such as a large
   * one that would be read back for nothing. Defaults to every column.
   */
  select?: readonly S[];
}

/** A row as stored after a write, with the columns named in `select`, or else all. */
export type Written<T extends AnyTable, S extends keyof Row<T>> = [S] extends [
  never,
]
  ? Row<T>
  : Pick<Row<T>, S>;

export interface InsertOrIgnoreOptions<
  T extends AnyTable,
  S extends keyof Row<T> = never,
> extends WriteOptions<T, S> {
  /** The columns of the one unique index to check. Defaults to every unique index. */
  conflict?: readonly KeyOf<T>[];
}

export interface UpsertOptions<
  T extends AnyTable,
  S extends keyof Row<T> = never,
> extends WriteOptions<T, S> {
  /** The columns of the unique index a conflicting row matches on. */
  conflict: readonly KeyOf<T>[];
  /**
   * Columns to overwrite on a conflict. Defaults to every given column but the
   * conflict's; one left to its `defaultFn` keeps the stored value.
   */
  update?: readonly KeyOf<T>[];
}
