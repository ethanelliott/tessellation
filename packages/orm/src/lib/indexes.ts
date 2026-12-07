import type { AnyColumn, Columns } from './table.js';

/** How the database builds an index. SQLite only has `btree`. */
export type IndexMethod = 'brin' | 'btree' | 'gin' | 'gist' | 'hash';

/** A column of the table being defined, for its primary key or an index. */
export interface KeyColumn<C extends Columns> {
  readonly column: AnyColumn;
  /** The column's quoted name, for an index's `where`. */
  readonly sql: string;
  readonly phantom?: (columns: C) => C;
}

/** A column of the table being defined, for an index. */
export interface IndexColumn<C extends Columns> extends KeyColumn<C> {
  readonly descending: boolean;
  /** Orders this column descending in the index. */
  desc: () => IndexColumn<C>;
}

/** The columns `table()` hands to its `indexes` option. */
export type IndexColumns<C extends Columns> = {
  readonly [K in keyof C]: IndexColumn<C>;
};

/** The columns `table()` hands to its `primaryKey` option. */
export type KeyColumns<C extends Columns> = {
  readonly [K in keyof C]: KeyColumn<C>;
};

export interface IndexSpec {
  readonly columns: readonly {
    readonly column: AnyColumn;
    readonly descending: boolean;
  }[];
  readonly unique: boolean;
  readonly method: IndexMethod | undefined;
  readonly predicate: string | undefined;
}

/** An index over columns of one table, made by `index()` or `unique()`. */
export interface IndexDefinition<C extends Columns> extends IndexSpec {
  readonly columns: readonly IndexColumn<C>[];
  /** Builds the index with `method` instead of `btree`. PostgreSQL only. */
  using: (method: IndexMethod) => IndexDefinition<C>;
  /**
   * Indexes only the rows `predicate` holds for, as a partial index:
   * `` index(c.ownerId).where(`${c.archivedAt.sql} is null`) ``.
   */
  where: (predicate: string) => IndexDefinition<C>;
}

type NonEmpty<T> = readonly [T, ...T[]];

export function indexColumn<C extends Columns>(
  column: AnyColumn,
  name: string,
  descending = false,
): IndexColumn<C> {
  return {
    column,
    sql: `"${name.replaceAll('"', '""')}"`,
    descending,
    desc: () => indexColumn<C>(column, name, true),
  };
}

function definition<C extends Columns>(
  spec: IndexSpec & { readonly columns: readonly IndexColumn<C>[] },
): IndexDefinition<C> {
  return {
    ...spec,
    using: (method) => definition({ ...spec, method }),
    where: (predicate) => definition({ ...spec, predicate }),
  };
}

/** An index over columns of the table, in order: `index(c.teamId, c.joinedAt.desc())`. */
export function index<C extends Columns>(
  ...columns: NonEmpty<IndexColumn<C>>
): IndexDefinition<C> {
  return definition({
    columns,
    unique: false,
    method: undefined,
    predicate: undefined,
  });
}

/** A unique index over columns of the table, in order. */
export function unique<C extends Columns>(
  ...columns: NonEmpty<IndexColumn<C>>
): IndexDefinition<C> {
  return definition({
    columns,
    unique: true,
    method: undefined,
    predicate: undefined,
  });
}
