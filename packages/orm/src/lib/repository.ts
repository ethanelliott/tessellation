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
  FindOneOptions,
  FindOptions,
  GetOptions,
  KeyOf,
  MissingOption,
  NearestOptions,
  Neighbor,
  NoRelations,
  Page,
  PageOptions,
  RankedOptions,
  Selected,
  Values,
  VectorKeyOf,
  WithOption,
} from './find-options.js';
import type { PlannedRow } from './insert-batches.js';
import { checkAnyRow, checkNamesOneRow } from './names-rows.js';
import { RowNotFoundError } from './row-not-found-error.js';
import { readerOf } from './row-reader.js';
import { RowReads } from './row-reads.js';
import { RowWrites } from './row-writes.js';
import { allUpserted } from './scoped-upsert.js';
import { StaleRowError } from './stale-row-error.js';
import { DISTANCE, preciseAlias, Statements } from './statements.js';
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
  WriteOptions,
  Written,
} from './write-options.js';
import {
  onlyRow,
  returnedKeys,
  type RowWriter,
  writtenRows,
} from './written-rows.js';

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
    return (await this.reads.load(options)) as Selected<T, W, S>[];
  }

  /**
   * The first row matching `where`, or undefined. Without a `where`, or with
   * `{}`, that is the first of all rows.
   *
   * ```ts
   * const latest = await db.from(orders).findOne({ customerId }, { orderBy: { createdAt: 'desc' } });
   * ```
   */
  async findOne<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    where?: Where<T>,
    options: FindOneOptions<T, W, S> = {},
  ): Promise<Selected<T, W, S> | undefined> {
    checkAnyRow(where, this.table, 'findOne');
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    const rows = (await this.reads.load({
      ...options,
      where,
      limit: 1,
    })) as Selected<T, W, S>[];
    return rows.at(0);
  }

  /**
   * The one row that `where` names by its primary key or a unique index.
   * Throws `RowNotFoundError` when there is none, which HTTP answers with a
   * 404, so there is nothing to check.
   *
   * ```ts
   * const order = await db.from(orders).get({ id }, { with: { lines: true } });
   * ```
   */
  async get<
    const W extends WithOption<T> = NoRelations,
    const S extends KeyOf<T> = KeyOf<T>,
  >(
    where: Where<T>,
    { missing, ...options }: GetOptions<T, W, S> = {},
  ): Promise<Selected<T, W, S>> {
    this.checkOne(where, 'get');
    return this.found(
      await this.findOne<W, S>(where, options as FindOneOptions<T, W, S>),
      missing,
    );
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
    const rows = await this.reads.load({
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
    const nearest = { key: column, to };
    const { rows, raw } = await this.reads.read({
      ...rest,
      nearest,
      where: { and: [where, this.statements.near(nearest, within)] },
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    const found = this.reads.trimmed(rows, rest) as Selected<T, W, S>[];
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
    const keys = this.reads.keysOf(rest);
    const batches = this.executor.batches(
      this.statements.select({ ...rest, columns: keys }),
      {
        size: batchSize(batch),
        read: async (raw) =>
          this.reads.trimmed(await this.reads.loaded(raw, rest, keys), rest),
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
    const { rows, raw } = await this.reads.read(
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
    const page = this.reads.trimmed(items, options) as Selected<T, W, S>[];
    return { items: page, next };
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
   * Whether any row matches. Without a `where`, or with `{}`, that is any row
   * at all.
   */
  async exists(where?: Where<T>): Promise<boolean> {
    checkAnyRow(where, this.table, 'exists');
    const { rows } = await this.executor.query(this.statements.exists(where));
    return rows.length > 0;
  }

  /** Inserts a row and returns it as stored, defaults included. */
  async insert<const S extends keyof Row<T> = never>(
    values: Insert<T>,
    options?: WriteOptions<T, S>,
  ): Promise<Written<T, S>> {
    const rows = await this.insertMany([values], options);
    return onlyRow(rows, 'insert', this.table);
  }

  /**
   * Inserts rows, in as few statements as their columns and the database
   * allow, and returns them in order. Inserts every row or, if one fails, none.
   */
  async insertMany<const S extends keyof Row<T> = never>(
    values: readonly Insert<T>[],
    { select }: WriteOptions<T, S> = {},
  ): Promise<Written<T, S>[]> {
    return this.write(this.writes.insert(values), {
      select,
      statement: ({ rows }) => this.statements.insert(rows),
    });
  }

  /**
   * Inserts the rows that no stored row conflicts with, and returns those
   * inserted: safe to repeat, and to run at the same time as others.
   *
   * ```ts
   * const added = await db.from(tags).insertOrIgnore([{ slug: 'soup' }, { slug: 'main' }]);
   * ```
   */
  async insertOrIgnore<const S extends keyof Row<T> = never>(
    values: readonly Insert<T>[],
    { conflict, select }: InsertOrIgnoreOptions<T, S> = {},
  ): Promise<Written<T, S>[]> {
    return this.write(this.writes.insert(values), {
      select,
      statement: ({ rows }) => this.statements.insertOrIgnore(rows, conflict),
      ignoring: {
        conflict: conflict?.map((key) => columnName(columnOf(this.table, key))),
      },
    });
  }

  /**
   * Inserts a row, or updates the one it conflicts with, and returns it.
   * Columns with `onUpdate()` are set on an update too, and a row marked as
   * deleted is restored.
   */
  async upsert<const S extends keyof Row<T> = never>(
    values: Insert<T>,
    options: UpsertOptions<T, S>,
  ): Promise<Written<T, S>> {
    const rows = await this.upsertMany([values], options);
    return onlyRow(rows, 'upsert', this.table);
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
  async upsertMany<const S extends keyof Row<T> = never>(
    values: readonly Insert<T>[],
    options: UpsertOptions<T, S>,
  ): Promise<Written<T, S>[]> {
    const { writes, table, executor } = this;
    const { conflict, select } = options;
    const upsert = async (): Promise<Written<T, S>[]> =>
      this.write(writes.upserts(values, options), {
        select,
        statement: ({ rows, update }) => writes.upsert(rows, update, conflict),
      });
    return allUpserted(upsert, { table, executor, count: values.length });
  }

  /**
   * Updates the rows matching `where` and returns them as stored.
   *
   * ```ts
   * await db.from(photos).update({ id }, { position }, { select: ['id'] });
   * ```
   */
  async update<const S extends keyof Row<T> = never>(
    where: Where<T>,
    values: Update<T>,
    options?: WriteOptions<T, S>,
  ): Promise<Written<T, S>[]> {
    return this.returned(this.writes.update(where, values), options);
  }

  /**
   * Updates the one row that `where` names by its primary key or a unique
   * index, and returns it as stored. Throws `RowNotFoundError` when there is
   * none, which HTTP answers with a 404. With nothing to set it returns the row
   * as it is.
   *
   * ```ts
   * await db.from(notes).updateOne({ id: params.id }, body);
   * ```
   */
  async updateOne<const S extends keyof Row<T> = never>(
    where: Where<T>,
    values: Update<T>,
    { missing, select }: MissingOption & WriteOptions<T, S> = {},
  ): Promise<Written<T, S>> {
    this.checkOne(where, 'updateOne');
    const updated = Object.values(values).every((value) => value === undefined)
      ? await this.reads.load({ where, select: returnedKeys(select) })
      : await this.update(where, values, { select });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column.
    return this.found((updated as Written<T, S>[]).at(0), missing);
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
  async updateUnchanged<const S extends keyof Row<T> = never>(
    row: Partial<Row<T>>,
    values: Update<T>,
    options?: WriteOptions<T, S>,
  ): Promise<Written<T, S>> {
    const { writes } = this;
    const update = writes.update(writes.unchanged(row), values);
    const stored = (await this.returned(update, options)).at(0);
    if (stored === undefined) {
      throw new StaleRowError(tableName(this.table));
    }
    return stored;
  }

  /**
   * Adds to numeric columns of the rows matching `where`, in the database so
   * that concurrent increments are not lost, and returns the rows as stored.
   */
  async increment<const S extends keyof Row<T> = never>(
    where: Where<T>,
    amounts: Increments<T>,
    options?: WriteOptions<T, S>,
  ): Promise<Written<T, S>[]> {
    return this.returned(this.writes.increment(where, amounts), options);
  }

  /**
   * Deletes the rows matching `where`, and says how many. On a table with a
   * `deletedAt()` column it marks them as deleted instead.
   */
  async delete(where: Where<T>): Promise<number> {
    return this.countOf(this.writes.delete(where));
  }

  /**
   * Deletes the one row that `where` names by its primary key or a unique
   * index, as `delete()` does. Throws `RowNotFoundError` when there is none,
   * which HTTP answers with a 404.
   *
   * ```ts
   * r.delete('/:id', {
   *   handler: ({ params }) => inject(Database).from(notes).deleteOne({ id: params.id }),
   * });
   * ```
   */
  async deleteOne(
    where: Where<T>,
    { missing }: MissingOption = {},
  ): Promise<void> {
    this.checkOne(where, 'deleteOne');
    const deleted = await this.delete(where);
    this.found(deleted === 0 ? undefined : deleted, missing);
  }

  /**
   * Brings back the rows matching `where` that `delete()` marked in a
   * `deletedAt()` column, and returns them as stored.
   */
  async restore<const S extends keyof Row<T> = never>(
    where: Where<T>,
    options?: WriteOptions<T, S>,
  ): Promise<Written<T, S>[]> {
    return this.returned(this.writes.restore(where), options);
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

  private get reads(): RowReads<Q> {
    const { table, dialect, executor, statements } = this;
    return new RowReads({
      table,
      dialect,
      executor,
      statements,
      related: (target) => this.related(target).reads,
    });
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

  private checkOne(where: Where<T>, action: string): void {
    const { withDeleted } = this.statements;
    checkNamesOneRow(where, { table: this.table, withDeleted, action });
  }

  private found<R>(row: R | undefined, missing: string | undefined): R {
    if (row === undefined) {
      throw new RowNotFoundError(tableName(this.table), missing);
    }
    return row;
  }

  private async countOf(query: Q): Promise<number> {
    return (await this.executor.query(query)).rowCount;
  }

  private async write<S extends keyof Row<T>>(
    planned: readonly PlannedRow[],
    how: Pick<RowWriter<Q>, 'statement' | 'ignoring'> & WriteOptions<T, S>,
  ): Promise<Written<T, S>[]> {
    const { statements, executor } = this;
    const keys = returnedKeys(how.select);
    const writer = { ...how, statements, executor, keys };
    return this.asRows(await writtenRows(planned, writer), keys);
  }

  private async returned<S extends keyof Row<T>>(
    write: Q,
    { select }: WriteOptions<T, S> = {},
  ): Promise<Written<T, S>[]> {
    const keys = returnedKeys(select);
    const query = this.statements.returning(write, keys);
    return this.asRows((await this.executor.query(query)).rows, keys);
  }

  async rows(query: Q): Promise<Row<T>[]> {
    return this.asRows((await this.executor.query(query)).rows, undefined);
  }

  private asRows<S extends keyof Row<T> = never>(
    rows: readonly Values[],
    keys: readonly string[] | undefined,
  ): Written<T, S>[] {
    const read = readerOf(this.table, this.dialect, keys);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the reader reads and converts the columns that the query returns.
    return rows.map(read) as Written<T, S>[];
  }
}
