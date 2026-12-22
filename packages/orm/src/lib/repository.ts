import {
  type AggregateOptions,
  AggregateQuery,
  type AggregateRow,
  type Aggregates,
} from './aggregate.js';
import { afterCursor, encodeCursor, pageOrder } from './cursor.js';
import type { Executor, QueryDialect, SqlFragment } from './dialect.js';
import { insertBatches } from './insert-batches.js';
import { loadRelations } from './load-relations.js';
import { preciseAlias, Statements } from './statements.js';
import {
  type AnyTable,
  columnName,
  columnOf,
  type ColumnsOf,
  type Insert,
  type Many,
  metaOf,
  type One,
  type RelationsOf,
  type Row,
  tableName,
  type Update,
} from './table.js';
import { namesRows, type Where } from './where.js';

type KeyOf<T extends AnyTable> = keyof ColumnsOf<T> & string;

/** Relations to load with each row: `{ author: true }`. */
export type WithOption<T extends AnyTable> = {
  [K in keyof RelationsOf<T>]?: true;
};

type RelationValue<R> =
  R extends One<infer Target, infer Null>
    ? Null extends true
      ? Row<Target> | null
      : Row<Target>
    : R extends Many<infer Target>
      ? Row<Target>[]
      : never;

/** A row with the relations named in `with`. */
export type Loaded<T extends AnyTable, W> = Row<T> & {
  [
    K in keyof W & keyof RelationsOf<T> as W[K] extends true ? K : never
  ]: RelationValue<RelationsOf<T>[K]>;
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
  where?: Where<T>;
  /** Columns to sort by, in order: `{ createdAt: 'desc', name: 'asc' }`. */
  orderBy?: { [K in keyof ColumnsOf<T>]?: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
  /** Relations to load, one query each. */
  with?: W & Record<Exclude<keyof W, keyof RelationsOf<T>>, never>;
}

export interface PageOptions<
  T extends AnyTable,
  W,
  S extends KeyOf<T> = KeyOf<T>,
> extends Omit<FindOptions<T, W, S>, 'limit' | 'offset'> {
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

type NumericKey<T extends AnyTable> = {
  [K in KeyOf<T>]: NonNullable<Row<T>[K]> extends number | bigint ? K : never;
}[KeyOf<T>];

/** Amounts to add to numeric columns, negative to subtract. */
export type Increments<T extends AnyTable> = {
  [K in NumericKey<T>]?: NonNullable<Row<T>[K]> extends bigint
    ? bigint
    : number;
};

export interface UpsertOptions<T extends AnyTable> {
  /** The columns of the unique index a conflicting row matches on. */
  conflict: readonly KeyOf<T>[];
  /**
   * Columns to overwrite on a conflict. Defaults to every given column but the
   * conflict's; one left to its `defaultFn` keeps the stored value.
   */
  update?: readonly KeyOf<T>[];
}

type Values = Readonly<Record<string, unknown>>;

interface ReadOptions {
  readonly select?: readonly string[] | undefined;
  readonly where?: Values | undefined;
  readonly orderBy?: Values | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly with?: Values | undefined;
}
// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- no relations asked for.
type NoRelations = Record<never, never>;

/**
 * Typed queries on one table: `db.from(recipes)`. Queries go through the
 * database's `query()`, so they join the ambient transaction and are traced.
 */
export class Repository<
  T extends AnyTable,
  Q extends SqlFragment = SqlFragment,
> {
  private readonly statements: Statements<Q>;

  constructor(
    readonly table: T,
    private readonly dialect: QueryDialect<Q>,
    private readonly executor: Executor<Q>,
  ) {
    this.statements = new Statements(table, dialect);
  }

  /** Rows matching `where`, sorted, limited, with the columns and relations asked for. */
  async find<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(options: FindOptions<T, W, S> = {}): Promise<Selected<T, W, S>[]> {
    const { rows } = await this.read(options);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    return this.trimmed(rows, options) as Selected<T, W, S>[];
  }

  /** The first row matching, or undefined. */
  async findOne<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    options: Omit<FindOptions<T, W, S>, 'limit'> = {},
  ): Promise<Selected<T, W, S> | undefined> {
    return (await this.find({ ...options, limit: 1 })).at(0);
  }

  /**
   * One page of rows, continuing after the `after` cursor. Rows are sorted
   * by `orderBy` and then the primary key, which keeps pages stable while
   * rows are added; order by columns that are never null.
   */
  async page<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(options: PageOptions<T, W, S>): Promise<Page<Selected<T, W, S>>> {
    const { limit, after, ...rest } = options;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError(`page() needs a limit of 1 or more, not ${limit}.`);
    }
    const order = pageOrder(this.table, options.orderBy);
    const where =
      after === undefined
        ? options.where
        : { and: [options.where ?? {}, afterCursor(order, after)] };
    const { rows, raw } = await this.read(
      {
        ...rest,
        where,
        orderBy: Object.fromEntries(order),
        limit: limit + 1,
      },
      order.map(([key]) => key),
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const next =
      rows.length > limit && last !== undefined
        ? encodeCursor(order, last, (key) => raw[limit - 1][preciseAlias(key)])
        : undefined;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    return { items: this.trimmed(items, options) as Selected<T, W, S>[], next };
  }

  /**
   * Counts, sums, averages, minimums and maximums, over every matching row
   * or per group of `groupBy` columns.
   *
   * ```ts
   * await db.from(tasks).aggregate({
   *   groupBy: ['projectId'],
   *   select: { tasks: count(), estimate: sum('estimate') },
   *   orderBy: { estimate: 'desc' },
   * });
   * ```
   */
  async aggregate<
    const G extends KeyOf<T> = never,
    const A extends Aggregates<T> = Aggregates<T>,
  >(options: AggregateOptions<T, G, A>): Promise<AggregateRow<T, G, A>[]> {
    const query = new AggregateQuery(this.table, this.dialect);

    const loose = options as AggregateOptions<
      AnyTable,
      string,
      Aggregates<AnyTable>
    >;
    const { rows } = await this.executor.query(query.statement(loose));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each grouped column and aggregate was read and converted by name.
    return rows.map((raw) => query.row(raw, loose)) as AggregateRow<T, G, A>[];
  }

  /** How many rows match. */
  async count(where?: Where<T>): Promise<number> {
    const { rows } = await this.executor.query(this.statements.count(where));
    return Number(rows[0]?.['count'] ?? 0);
  }

  /** Whether any row matches. */
  async exists(where: Where<T>): Promise<boolean> {
    const { rows } = await this.executor.query(this.statements.exists(where));
    return rows.length > 0;
  }

  /** Inserts a row and returns it as stored, defaults included. */
  async insert(values: Insert<T>): Promise<Row<T>> {
    const row = (await this.insertMany([values])).at(0);
    if (row === undefined) {
      throw new Error(
        `The insert into ${tableName(this.table)} returned no row.`,
      );
    }
    return row;
  }

  /**
   * Inserts rows, in as few statements as their columns and the database
   * allow, and returns them in order. Inserts every row or, if one fails, none.
   */
  async insertMany(values: readonly Insert<T>[]): Promise<Row<T>[]> {
    const batches = insertBatches(
      values.map((value) => this.insertValues(value)),
      this.dialect.maxParameters ?? Number.POSITIVE_INFINITY,
    );
    const insert = async (): Promise<Row<T>[]> => {
      const inserted: Row<T>[][] = [];
      for (const batch of batches) {
        inserted.push(
          await this.rows(
            this.statements.returning(this.statements.insert(batch)),
          ),
        );
      }
      return inserted.flat();
    };
    return batches.length > 1 && this.executor.transaction !== undefined
      ? this.executor.transaction(insert)
      : insert();
  }

  /**
   * Inserts a row, or updates the one it conflicts with, and returns it.
   * Columns with `onUpdate()` are set on an update too.
   */
  async upsert(values: Insert<T>, options: UpsertOptions<T>): Promise<Row<T>> {
    const row = this.insertValues(values);
    const conflict = new Set<string>(options.conflict);
    const update =
      options.update ??
      this.entries(values)
        .map(([key]) => key)
        .filter((key) => !conflict.has(key));
    const set =
      update.length === 0
        ? []
        : this.onUpdate(new Set([...update, ...conflict]));
    const stored = (
      await this.rows(
        this.statements.upsert(row, {
          conflict: options.conflict,
          update,
          set,
        }),
      )
    ).at(0);
    if (stored === undefined) {
      throw new Error(
        `The upsert into ${tableName(this.table)} returned no row.`,
      );
    }
    return stored;
  }

  /** Updates the rows matching `where` and returns them as stored. */
  async update(where: Where<T>, values: Update<T>): Promise<Row<T>[]> {
    const set = this.entries(values);
    if (set.length === 0) {
      throw new TypeError('update() needs at least one column to set.');
    }
    set.push(...this.onUpdate(new Set(set.map(([key]) => key))));
    return this.rows(this.statements.update(guarded(where, 'update'), set));
  }

  /**
   * Adds to numeric columns of the rows matching `where`, in the database so
   * that concurrent increments are not lost, and returns the rows as stored.
   */
  async increment(where: Where<T>, amounts: Increments<T>): Promise<Row<T>[]> {
    const increments = Object.entries(amounts).filter(
      ([, amount]) => amount !== undefined,
    );
    if (increments.length === 0) {
      throw new TypeError('increment() needs at least one column to add to.');
    }
    for (const [key, amount] of increments) {
      if (
        typeof amount !== 'bigint' &&
        (typeof amount !== 'number' || !Number.isFinite(amount))
      ) {
        throw new TypeError(`increment() needs a number for ${key}.`);
      }
    }
    return this.rows(
      this.statements.update(
        guarded(where, 'increment'),
        this.onUpdate(new Set(increments.map(([key]) => key))),
        increments,
      ),
    );
  }

  /** Deletes the rows matching `where`, and says how many. */
  async delete(where: Where<T>): Promise<number> {
    const { rowCount } = await this.executor.query(
      this.statements.delete(guarded(where, 'delete')),
    );
    return rowCount;
  }

  /** A repository for another table, on the same database. */
  sibling<U extends AnyTable>(table: U): Repository<U, Q> {
    return new Repository(table, this.dialect, this.executor);
  }

  private related(table: AnyTable): {
    find: (options: FindOptions<AnyTable, NoRelations>) => Promise<Values[]>;
  } {
    const repository = new Repository(table, this.dialect, this.executor);
    return { find: async (options) => repository.find(options) };
  }

  async rows(query: Q): Promise<Row<T>[]> {
    const { rows } = await this.executor.query(query);
    return rows.map((raw) => this.fromDriver(raw));
  }

  private async read(
    options: ReadOptions,
    precise: readonly string[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; raw: readonly Values[] }> {
    const keys =
      options.select === undefined
        ? undefined
        : [
            ...new Set([
              ...options.select,
              ...precise,
              ...this.relationKeys(options.with),
            ]),
          ];
    const { rows: raw } = await this.executor.query(
      this.statements.select({ ...options, columns: keys, precise }),
    );
    const rows: Record<string, unknown>[] = raw.map((row) =>
      this.fromDriver(row, keys),
    );
    if (options.with !== undefined) {
      await loadRelations(
        { table: this.table, related: (table) => this.related(table) },
        rows,
        options.with,
      );
    }
    return { rows, raw };
  }

  private trimmed(
    rows: Record<string, unknown>[],
    options: ReadOptions,
  ): Record<string, unknown>[] {
    if (options.select === undefined) {
      return rows;
    }
    const kept = new Set<string>([
      ...options.select,
      ...Object.keys(options.with ?? {}),
    ]);
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => kept.has(key))),
    );
  }

  private relationKeys(wanted: object | undefined): string[] {
    const { relations } = metaOf(this.table);
    return Object.keys(wanted ?? {})
      .filter((name) => Object.hasOwn(relations, name))
      .map((name) => relations[name].from);
  }

  private onUpdate(given: ReadonlySet<string>): [string, unknown][] {
    const set: [string, unknown][] = [];
    for (const key of metaOf(this.table).keys) {
      const onUpdate = columnOf(this.table, key).config.onUpdate;
      if (onUpdate !== undefined && !given.has(key)) {
        set.push([key, onUpdate()]);
      }
    }
    return set;
  }

  private fromDriver(raw: Values, keys?: readonly string[]): Row<T> {
    const row: Record<string, unknown> = {};
    for (const key of keys ?? metaOf(this.table).keys) {
      const column = columnOf(this.table, key);
      const value = raw[columnName(column)];
      row[key] =
        value === null || value === undefined
          ? null
          : this.dialect.fromDriver(column.config, value);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- every column was read and converted above.
    return row as Row<T>;
  }

  private insertValues(values: Values): [string, unknown][] {
    const entries = this.entries(values);
    const given = new Set(entries.map(([key]) => key));
    for (const key of metaOf(this.table).keys) {
      const { defaultFn } = columnOf(this.table, key).config;
      if (defaultFn !== undefined && !given.has(key)) {
        entries.push([key, defaultFn()]);
      }
    }
    return entries;
  }

  private entries(values: Values): [string, unknown][] {
    const entries: [string, unknown][] = [];
    for (const [key, value] of Object.entries(values)) {
      columnOf(this.table, key);
      if (value !== undefined) {
        entries.push([key, value]);
      }
    }
    return entries;
  }
}

function guarded(where: Values, action: string): Values {
  if (!namesRows(where)) {
    throw new TypeError(
      `${action}() needs a where that names the rows; to ${action} every row, write the query with sql.`,
    );
  }
  return where;
}
