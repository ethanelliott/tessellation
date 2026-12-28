import type { Nearest } from './statements.js';
import type {
  AnyTable,
  ColumnsOf,
  Many,
  One,
  RelationsOf,
  Row,
} from './table.js';
import type { Where } from './where.js';

export type KeyOf<T extends AnyTable> = keyof ColumnsOf<T> & string;

/** Columns to sort by, in order: `{ createdAt: 'desc', name: 'asc' }`. */
export type OrderBy<T extends AnyTable> = {
  [K in keyof ColumnsOf<T>]?: 'asc' | 'desc';
};

/** How to load a relation to one row: its columns, and relations of its own. */
export interface OneRelationOptions<T extends AnyTable> {
  /** Columns to read. Defaults to every column. */
  select?: readonly KeyOf<T>[];
  /** Relations to load with the related row. */
  with?: WithOption<T>;
}

/** How to load a relation to many rows: which, in what order, and with what. */
export interface ManyRelationOptions<
  T extends AnyTable,
> extends OneRelationOptions<T> {
  /** Loads only the related rows that match. */
  where?: Where<T>;
  /** The order of each row's related rows. Defaults to that of the relation, or else to the primary key. */
  orderBy?: OrderBy<T>;
}

type TargetOf<R> =
  R extends One<infer Target, boolean>
    ? Target
    : R extends Many<infer Target>
      ? Target
      : never;

type OptionsOf<R> =
  R extends Many<infer Target>
    ? ManyRelationOptions<Target>
    : OneRelationOptions<TargetOf<R>>;

/**
 * Relations to load with each row: `{ author: true }`, or
 * `{ steps: { orderBy: { position: 'asc' }, with: { photos: true } } }`.
 */
export type WithOption<T extends AnyTable> = {
  [K in keyof RelationsOf<T>]?: true | OptionsOf<RelationsOf<T>[K]>;
};

type Without<Keys extends PropertyKey> = Record<Keys, never>;

type NestedWith<R, O> = O extends { with: infer W }
  ? { with: KnownWith<TargetOf<R>, W> }
  : unknown;

type KnownWith<T extends AnyTable, W> = Without<
  Exclude<keyof W, keyof RelationsOf<T>>
> & {
  [K in keyof W & keyof RelationsOf<T>]: W[K] extends true
    ? true
    : Without<Exclude<keyof W[K], keyof OptionsOf<RelationsOf<T>[K]>>> &
        NestedWith<RelationsOf<T>[K], W[K]>;
};

// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- no relations asked for.
export type NoRelations = Record<never, never>;

type RelatedRow<T extends AnyTable, O> = O extends true
  ? Row<T>
  : O extends { select: readonly (infer S)[] }
    ? Pick<
        Loaded<T, WithOf<O>>,
        Extract<S | keyof WithOf<O>, keyof Loaded<T, WithOf<O>>>
      >
    : Loaded<T, WithOf<O>>;

type WithOf<O> = O extends { with: infer W } ? W : NoRelations;

type RelationValue<R, O> =
  R extends One<infer Target, infer Null>
    ? Null extends true
      ? RelatedRow<Target, O> | null
      : RelatedRow<Target, O>
    : R extends Many<infer Target>
      ? RelatedRow<Target, O>[]
      : never;

/** A row with the relations named in `with`. */
export type Loaded<T extends AnyTable, W> = Row<T> & {
  [
    K in keyof W & keyof RelationsOf<T> as W[K] extends object | true
      ? K
      : never
  ]: RelationValue<RelationsOf<T>[K], W[K]>;
};

/** A row with the columns named in `select`, and the relations named in `with`. */
export type Selected<T extends AnyTable, W, S extends KeyOf<T>> = [
  KeyOf<T>,
] extends [S]
  ? Loaded<T, W>
  : Pick<Loaded<T, W>, Extract<S | keyof W, keyof Loaded<T, W>>>;

export interface FindOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> {
  /** Columns to read, leaving the others out of each row. Defaults to every column. */
  select?: readonly S[];
  /** Leaves out rows whose selected columns repeat an earlier row's. Not with `with` or `forUpdate`. */
  distinct?: boolean;
  where?: Where<T>;
  /** Columns to sort by, in order: `{ createdAt: 'desc', name: 'asc' }`. */
  orderBy?: OrderBy<T>;
  limit?: number;
  offset?: number;
  /** Relations to load, one query each: `true`, or options with relations of their own. */
  with?: W & KnownWith<T, W>;
  /**
   * Locks the rows until the transaction ends, so no other can change them.
   * When some are locked already it waits; `'skip locked'` leaves those out,
   * and `'nowait'` throws. Needs a `transaction()`.
   */
  forUpdate?: true | 'skip locked' | 'nowait';
}

/** How `findOne()` reads the row that its `where` names. */
export type FindOneOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> = Omit<FindOptions<T, W, S>, 'distinct' | 'limit' | 'where'>;

/** What `get()`, `updateOne()` and `deleteOne()` say when there is no such row. */
export interface MissingOption {
  /** The message of the `RowNotFoundError`, which HTTP sends to the client with a 404. */
  missing?: string;
}

/** How `get()` reads the row that its `where` names. */
export type GetOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> = MissingOption & Omit<FindOneOptions<T, W, S>, 'offset' | 'orderBy'>;

/** How `search()` reads rows. The best matches come first. */
export type RankedOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> = Omit<FindOptions<T, W, S>, 'orderBy' | 'distinct' | 'forUpdate'>;

/** How `nearest()` reads rows. The nearest come first. */
export type NearestOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> = Omit<RankedOptions<T, W, S>, 'limit'> & {
  /** How many rows to read at most. */
  limit: number;
  /** Leaves out rows further away than this. */
  within?: number;
};

/** A row `nearest()` found, and how far its vector is from the one given. */
export interface Neighbor<R> {
  readonly row: R;
  /** Lower is nearer, on the scale of the column's `distance`. */
  readonly distance: number;
}

/** The columns of a table that hold vectors. */
export type VectorKeyOf<T extends AnyTable> = {
  [K in KeyOf<T>]: Row<T>[K] extends number[] | null ? K : never;
}[KeyOf<T>];

export interface PageOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> extends Omit<
  FindOptions<T, W, S>,
  'limit' | 'offset' | 'forUpdate' | 'distinct'
> {
  /** Rows per page. */
  limit: number;
  /** The `next` cursor of the page before; omit for the first page. */
  after?: string | undefined;
}

/** One page of rows, and the cursor of the next page if there is one. */
export interface Page<R> {
  readonly items: R[];
  /** Pass as `after` for the next page; undefined on the last page. */
  readonly next: string | undefined;
}

export type Values = Readonly<Record<string, unknown>>;

export interface ReadOptions {
  readonly select?: readonly string[] | undefined;
  readonly distinct?: boolean | undefined;
  readonly where?: Values | undefined;
  readonly orderBy?: Values | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly with?: Values | undefined;
  readonly forUpdate?: FindOptions<AnyTable, NoRelations>['forUpdate'];
  readonly withDeleted?: boolean | undefined;
  readonly rankBy?: string | undefined;
  readonly nearest?: Nearest | undefined;
}
