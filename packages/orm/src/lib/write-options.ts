import type { KeyOf } from './find-options.js';
import type { AnyTable, Row } from './table.js';

type NumericKey<T extends AnyTable> = {
  [K in KeyOf<T>]: NonNullable<Row<T>[K]> extends number | bigint ? K : never;
}[KeyOf<T>];

/** Amounts to add to numeric columns, negative to subtract. */
export type Increments<T extends AnyTable> = {
  [K in NumericKey<T>]?: NonNullable<Row<T>[K]> extends bigint
    ? bigint
    : number;
};

export interface InsertOrIgnoreOptions<T extends AnyTable> {
  /** The columns of the one unique index to check. Defaults to every unique index. */
  conflict?: readonly KeyOf<T>[];
}

export interface UpsertOptions<T extends AnyTable> {
  /** The columns of the unique index a conflicting row matches on. */
  conflict: readonly KeyOf<T>[];
  /**
   * Columns to overwrite on a conflict. Defaults to every given column but the
   * conflict's; one left to its `defaultFn` keeps the stored value.
   */
  update?: readonly KeyOf<T>[];
}
