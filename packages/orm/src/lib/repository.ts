import {
  type AggregateOptions,
  AggregateQuery,
  type AggregateRow,
  type Aggregates,
} from './aggregate.js';
import { afterCursor, encodeCursor, pageOrder } from './cursor.js';
import type { Executor, QueryDialect, SqlFragment } from './dialect.js';
import type {
  FindOptions,
  KeyOf,
  NoRelations,
  Page,
  PageOptions,
  ReadOptions,
  Selected,
  Values,
  WithOption,
} from './find-options.js';
import { insertBatches, type PlannedRow } from './insert-batches.js';
import { loadRelations } from './load-relations.js';
import { RowValues } from './row-values.js';
import { preciseAlias, Statements } from './statements.js';
import { batchSize, DEFAULT_BATCH, type StreamOptions } from './stream.js';
import {
  type AnyTable,
  columnName,
  columnOf,
  type Insert,
  metaOf,
  type Row,
  tableName,
  type Update,
} from './table.js';
import { namesRows, type Where } from './where.js';
import type {
  Increments,
  InsertOrIgnoreOptions,
  UpsertOptions,
} from './write-options.js';

/**
 * Typed queries on one table: `db.from(recipes)`. Queries go through the
 * database's `query()`, so they join the ambient transaction and are traced.
 */
export class Repository<
  T extends AnyTable,
  Q extends SqlFragment = SqlFragment,
> {
  private readonly statements: Statements<Q>;
  private readonly values: RowValues;

  constructor(
    readonly table: T,
    private readonly dialect: QueryDialect<Q>,
    private readonly executor: Executor<Q>,
  ) {
    this.statements = new Statements(table, dialect);
    this.values = new RowValues(table);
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
   * Rows matching `where` one at a time, read from the database in batches,
   * for results too large to hold in memory. Relations in `with` load for
   * each batch. Stop early by leaving the loop.
   *
   * ```ts
   * for await (const order of db.from(orders).stream({ with: { lines: true } })) {
   *   file.write(toCsv(order));
   * }
   * ```
   */
  async *stream<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    options: Omit<FindOptions<T, W, S>, 'forUpdate'> & StreamOptions = {},
  ): AsyncGenerator<Selected<T, W, S>, void, undefined> {
    const { batch = DEFAULT_BATCH, ...rest } = options;
    if (this.executor.batches === undefined) {
      throw new Error('This database cannot stream rows.');
    }
    const keys = this.keysOf(rest);
    const batches = this.executor.batches(
      this.statements.select({ ...rest, columns: keys }),
      {
        size: batchSize(batch),
        read: async (raw) =>
          this.trimmed(await this.loaded(raw, rest, keys), rest),
      },
    );
    for await (const rows of batches) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
      yield* rows as Selected<T, W, S>[];
    }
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
    return this.write(
      values.map((value) => ({ values: this.values.insert(value) })),
      ({ rows }) => this.statements.insert(rows),
    );
  }

  /**
   * Inserts the rows that no stored row conflicts with, and returns those
   * inserted: safe to repeat, and to run at the same time as others.
   *
   * ```ts
   * const added = await db.from(tags).insertOrIgnore([{ slug: 'soup' }, { slug: 'main' }]);
   * ```
   */
  async insertOrIgnore(
    values: readonly Insert<T>[],
    { conflict }: InsertOrIgnoreOptions<T> = {},
  ): Promise<Row<T>[]> {
    return this.write(
      values.map((value) => ({ values: this.values.insert(value) })),
      ({ rows }) => this.statements.insertOrIgnore(rows, conflict),
    );
  }

  /**
   * Inserts a row, or updates the one it conflicts with, and returns it.
   * Columns with `onUpdate()` are set on an update too.
   */
  async upsert(values: Insert<T>, options: UpsertOptions<T>): Promise<Row<T>> {
    const stored = (await this.upsertMany([values], options)).at(0);
    if (stored === undefined) {
      throw new Error(
        `The upsert into ${tableName(this.table)} returned no row.`,
      );
    }
    return stored;
  }

  /**
   * Inserts rows, or updates those they conflict with, in as few statements as
   * their columns allow, and returns them in order. Writes every row or, if
   * one fails, none. Of two rows for the same key, the later one wins.
   *
   * ```ts
   * await db.from(prices).upsertMany(quotes, { conflict: ['symbol'] });
   * ```
   */
  async upsertMany(
    values: readonly Insert<T>[],
    options: UpsertOptions<T>,
  ): Promise<Row<T>[]> {
    const conflict = new Set<string>(options.conflict);
    const rows = values.map((value) => {
      const row = this.values.insert(value);
      return {
        values: row,
        key: this.conflictKey(row, options.conflict),
        update:
          options.update ??
          this.values
            .given(value)
            .map(([key]) => key)
            .filter((key) => !conflict.has(key)),
      };
    });
    return this.write(rows, ({ rows: batch, update }) =>
      this.statements.upsert(batch, {
        conflict: options.conflict,
        update,
        set:
          update.length === 0
            ? []
            : this.values.onUpdate(new Set([...update, ...conflict])),
      }),
    );
  }

  /** Updates the rows matching `where` and returns them as stored. */
  async update(where: Where<T>, values: Update<T>): Promise<Row<T>[]> {
    const set = this.values.given(values);
    if (set.length === 0) {
      throw new TypeError('update() needs at least one column to set.');
    }
    set.push(...this.values.onUpdate(new Set(set.map(([key]) => key))));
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
        this.values.onUpdate(new Set(increments.map(([key]) => key))),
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
    load: (options: ReadOptions) => Promise<Record<string, unknown>[]>;
  } {
    const repository = this.sibling(table);
    return {
      load: async (options) =>
        repository.trimmed((await repository.read(options)).rows, options),
    };
  }

  private async write(
    planned: readonly PlannedRow[],
    statement: (batch: {
      rows: PlannedRow['values'][];
      update: readonly string[];
    }) => Q,
  ): Promise<Row<T>[]> {
    const batches = insertBatches(
      planned,
      (this.dialect.maxParameters ?? Number.POSITIVE_INFINITY) -
        metaOf(this.table).keys.length,
    );
    const run = async (): Promise<Row<T>[]> => {
      const written: Row<T>[][] = [];
      for (const batch of batches) {
        const query = statement({
          rows: batch.map((row) => row.values),
          update: batch[0]?.update ?? [],
        });
        written.push(await this.rows(this.statements.returning(query)));
      }
      return written.flat();
    };
    return batches.length > 1 && this.executor.transaction !== undefined
      ? this.executor.transaction(run)
      : run();
  }

  private conflictKey(
    row: PlannedRow['values'],
    conflict: readonly string[],
  ): string | undefined {
    const values = new Map(row);
    return conflict.every((key) => values.has(key))
      ? JSON.stringify(
          conflict.map((key) =>
            this.dialect.toDriver(
              columnOf(this.table, key).config,
              values.get(key),
            ),
          ),
          (_, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
        )
      : undefined;
  }

  async rows(query: Q): Promise<Row<T>[]> {
    const { rows } = await this.executor.query(query);
    return rows.map((raw) => this.fromDriver(raw));
  }

  private async read(
    options: ReadOptions,
    precise: readonly string[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; raw: readonly Values[] }> {
    if (
      options.forUpdate !== undefined &&
      this.executor.inTransaction === false
    ) {
      throw new Error(
        'forUpdate locks rows until the transaction ends, so it needs a transaction().',
      );
    }
    const keys = this.keysOf(options, precise);
    const { rows: raw } = await this.executor.query(
      this.statements.select({ ...options, columns: keys, precise }),
    );
    return { rows: await this.loaded(raw, options, keys), raw };
  }

  private keysOf(
    options: ReadOptions,
    precise: readonly string[] = [],
  ): string[] | undefined {
    return options.select === undefined
      ? undefined
      : [
          ...new Set([
            ...options.select,
            ...precise,
            ...this.relationKeys(options.with),
          ]),
        ];
  }

  private async loaded(
    raw: readonly Values[],
    options: ReadOptions,
    keys: readonly string[] | undefined,
  ): Promise<Record<string, unknown>[]> {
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
    return rows;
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
}

function guarded(where: Values, action: string): Values {
  if (!namesRows(where)) {
    throw new TypeError(
      `${action}() needs a where that names the rows; to ${action} every row, write the query with sql.`,
    );
  }
  return where;
}
