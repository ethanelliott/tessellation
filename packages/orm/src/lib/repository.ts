import {
  type AggregateOptions,
  AggregateQuery,
  type AggregateRow,
  type Aggregates,
} from './aggregate.js';
import { convertingDialect } from './converting-dialect.js';
import { afterCursor, encodeCursor, pageOrder } from './cursor.js';
import type { Executor, QueryDialect, SqlFragment } from './dialect.js';
import type {
  FindOptions,
  KeyOf,
  NearestOptions,
  Neighbor,
  NoRelations,
  Page,
  PageOptions,
  RankedOptions,
  ReadOptions,
  Selected,
  Values,
  VectorKeyOf,
  WithOption,
} from './find-options.js';
import type { PlannedRow } from './insert-batches.js';
import { loadRelations } from './load-relations.js';
import { checkAnyRow, checkConditions } from './names-rows.js';
import { rowReader, wholeRowReader } from './row-reader.js';
import { RowWrites } from './row-writes.js';
import { allUpserted } from './scoped-upsert.js';
import { StaleRowError } from './stale-row-error.js';
import {
  checkDistinct,
  DISTANCE,
  preciseAlias,
  Statements,
} from './statements.js';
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
import type { Where } from './where.js';
import type {
  Increments,
  InsertOrIgnoreOptions,
  UpsertOptions,
} from './write-options.js';
import { type RowWriter, writtenRows } from './written-rows.js';

/**
 * Typed queries on one table: `db.from(recipes)`. Queries go through the
 * database's `query()`, so they join the ambient transaction and are traced.
 */
export class Repository<
  T extends AnyTable,
  Q extends SqlFragment = SqlFragment,
> {
  private readonly dialect: QueryDialect<Q>;
  private statements: Statements<Q>;

  constructor(
    readonly table: T,
    dialect: QueryDialect<Q>,
    private readonly executor: Executor<Q>,
  ) {
    this.dialect = convertingDialect(dialect);
    this.statements = new Statements(table, this.dialect);
  }

  /**
   * The same queries, but on every row, those that `delete()` marked in a
   * `deletedAt()` column included. The same goes for the related rows in
   * `where` and `with`.
   *
   * ```ts
   * const bin = await db.from(notes).withDeleted().find({ where: { deletedAt: ne(null) } });
   * ```
   */
  withDeleted(): Repository<T, Q> {
    return this.related(this.table, true);
  }

  /** Rows matching `where`, sorted, limited, with the columns and relations asked for. */
  async find<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(options: FindOptions<T, W, S> = {}): Promise<Selected<T, W, S>[]> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    return (await this.load(options)) as Selected<T, W, S>[];
  }

  /**
   * The first row matching, or undefined. Without a `where` that is any row,
   * but one that names no rows, such as `{ id: undefined }`, is refused.
   */
  async findOne<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    options: Omit<FindOptions<T, W, S>, 'limit'> = {},
  ): Promise<Selected<T, W, S> | undefined> {
    checkAnyRow(options.where, this.table, 'findOne');
    return (await this.find({ ...options, limit: 1 })).at(0);
  }

  /**
   * Rows that match what someone searched for, the best first, on a table
   * with the `search` option. `text` is written as for a search engine:
   * `tomato soup`, `"tomato soup"`, `soup or stew`, `soup -tomato`.
   *
   * ```ts
   * await db.from(recipes).search('tomato soup', { where: { draft: false }, limit: 20 });
   * ```
   */
  async search<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    text: string,
    options: RankedOptions<T, W, S> = {},
  ): Promise<Selected<T, W, S>[]> {
    const { where = {} } = options;
    checkConditions(where);
    const rows = await this.load({
      ...options,
      where: { and: [{ matches: text }, where] },
      rankBy: text,
      orderBy: Object.fromEntries(
        metaOf(this.table).primaryKey.map((key) => [key, 'asc']),
      ),
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    return rows as Selected<T, W, S>[];
  }

  /**
   * The rows whose vector in `column` is nearest to `to`, the nearest first,
   * each with its distance. Rows without a vector are left out.
   *
   * ```ts
   * const found = await db.from(notes).nearest('embedding', await embed(question), {
   *   where: { ownerId },
   *   limit: 5,
   * });
   * ```
   */
  async nearest<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    column: VectorKeyOf<T>,
    to: readonly number[],
    options: NearestOptions<T, W, S>,
  ): Promise<Neighbor<Selected<T, W, S>>[]> {
    const { within, where = {}, ...rest } = options;
    checkConditions(where);
    const nearest = { key: column, to };
    const { rows, raw } = await this.read({
      ...rest,
      nearest,
      where: { and: [where, this.statements.near(nearest, within)] },
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    const found = this.trimmed(rows, rest) as Selected<T, W, S>[];
    return found.map((row, index) => ({
      row,
      distance: Number(raw[index][DISTANCE] ?? Number.NaN),
    }));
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
    checkConditions(options.where);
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
    const query = new AggregateQuery(this.statements);

    const { rows } = await this.executor.query(query.statement(options));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each grouped column and aggregate was read and converted by name.
    return rows.map((raw) => query.row(raw, options)) as AggregateRow<
      T,
      G,
      A
    >[];
  }

  /** How many rows match. */
  async count(where?: Where<T>): Promise<number> {
    const { rows } = await this.executor.query(this.statements.count(where));
    return Number(rows[0]?.['count'] ?? 0);
  }

  /**
   * Whether any row matches. Without a `where` that is any row at all, but one
   * that names no rows, such as `{ id: undefined }`, is refused.
   */
  async exists(where?: Where<T>): Promise<boolean> {
    checkAnyRow(where, this.table, 'exists');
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
    return this.write(this.writes.insert(values), ({ rows }) =>
      this.statements.insert(rows),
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
      this.writes.insert(values),
      ({ rows }) => this.statements.insertOrIgnore(rows, conflict),
      {
        conflict: conflict?.map((key) => columnName(columnOf(this.table, key))),
      },
    );
  }

  /**
   * Inserts a row, or updates the one it conflicts with, and returns it.
   * Columns with `onUpdate()` are set on an update too, and a row marked as
   * deleted is restored.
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
    const { writes, table, executor } = this;
    const upsert = async (): Promise<Row<T>[]> =>
      this.write(writes.upserts(values, options), ({ rows, update }) =>
        writes.upsert(rows, update, options.conflict),
      );
    return allUpserted(upsert, { table, executor, count: values.length });
  }

  /** Updates the rows matching `where` and returns them as stored. */
  async update(where: Where<T>, values: Update<T>): Promise<Row<T>[]> {
    return this.rows(this.writes.update(where, values));
  }

  /**
   * Updates a row by its primary key if its `version()` is still that of
   * `row`, and returns it as stored. Throws `StaleRowError` if the row was
   * changed or deleted since, so that no one's changes are lost.
   *
   * ```ts
   * await db.from(pages).updateUnchanged({ id, version }, { body });
   * ```
   */
  async updateUnchanged(
    row: Partial<Row<T>>,
    values: Update<T>,
  ): Promise<Row<T>> {
    const { writes } = this;
    const updated = await this.rows(
      writes.update(writes.unchanged(row), values),
    );
    const stored = updated.at(0);
    if (stored === undefined) {
      throw new StaleRowError(tableName(this.table));
    }
    return stored;
  }

  /**
   * Adds to numeric columns of the rows matching `where`, in the database so
   * that concurrent increments are not lost, and returns the rows as stored.
   */
  async increment(where: Where<T>, amounts: Increments<T>): Promise<Row<T>[]> {
    return this.rows(this.writes.increment(where, amounts));
  }

  /**
   * Deletes the rows matching `where`, and says how many. On a table with a
   * `deletedAt()` column it marks them as deleted instead.
   */
  async delete(where: Where<T>): Promise<number> {
    return this.countOf(this.writes.delete(where));
  }

  /**
   * Brings back the rows matching `where` that `delete()` marked in a
   * `deletedAt()` column, and returns them as stored.
   */
  async restore(where: Where<T>): Promise<Row<T>[]> {
    return this.rows(this.writes.restore(where));
  }

  /**
   * Deletes the rows matching `where` for good, whether or not they were
   * marked as deleted, and says how many.
   *
   * ```ts
   * await db.from(notes).purge({ deletedAt: lt(monthAgo) });
   * ```
   */
  async purge(where: Where<T>): Promise<number> {
    return this.countOf(this.writes.purge(where));
  }

  /** A repository for another table, on the same database. */
  sibling<U extends AnyTable>(table: U): Repository<U, Q> {
    return new Repository(table, this.dialect, this.executor);
  }

  private get writes(): RowWrites<Q> {
    return new RowWrites(this.statements);
  }

  private related<U extends AnyTable>(
    table: U,
    withDeleted = this.statements.withDeleted,
  ): Repository<U, Q> {
    const repository = this.sibling(table);
    repository.statements = new Statements(table, this.dialect, withDeleted);
    return repository;
  }

  /**
   * Runs the query of a materialized view again. Readers wait until it is
   * done, unless `concurrently` is set, which needs a unique index on the view.
   */
  async refresh({ concurrently = false } = {}): Promise<void> {
    await this.executor.query(this.statements.refresh(concurrently));
  }

  private async load(options: ReadOptions): Promise<Record<string, unknown>[]> {
    return this.trimmed((await this.read(options)).rows, options);
  }

  private async countOf(query: Q): Promise<number> {
    return (await this.executor.query(query)).rowCount;
  }

  private async write(
    planned: readonly PlannedRow[],
    statement: RowWriter<Q>['statement'],
    ignoring?: RowWriter<Q>['ignoring'],
  ): Promise<Row<T>[]> {
    const { statements, executor } = this;
    return this.asRows(
      await writtenRows(planned, { statements, executor, statement, ignoring }),
    );
  }

  async rows(query: Q): Promise<Row<T>[]> {
    return this.asRows((await this.executor.query(query)).rows);
  }

  private asRows(rows: readonly Values[]): Row<T>[] {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader reads and converts every column.
    return rows.map(wholeRowReader(this.table, this.dialect)) as Row<T>[];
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
    checkDistinct(options);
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
    const rows = raw.map(
      keys === undefined
        ? wholeRowReader(this.table, this.dialect)
        : rowReader(this.table, this.dialect, keys),
    );
    if (options.with !== undefined) {
      await loadRelations(
        {
          table: this.table,
          concurrent: this.executor.inTransaction === false,
          related: (table) => {
            const repository = this.related(table);
            return { load: async (wanted) => repository.load(wanted) };
          },
        },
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
}
