import type { Executor, QueryDialect, SqlFragment } from './dialect.js';
import { loadRelations } from './load-relations.js';
import { Statements } from './statements.js';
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
import type { Where } from './where.js';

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

export interface FindOptions<T extends AnyTable, W> {
  where?: Where<T>;
  /** Columns to sort by, in order: `{ createdAt: 'desc', name: 'asc' }`. */
  orderBy?: { [K in keyof ColumnsOf<T>]?: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
  /** Relations to load, one query each. */
  with?: W & Record<Exclude<keyof W, keyof RelationsOf<T>>, never>;
}

export interface UpsertOptions<T extends AnyTable> {
  /** The columns of the unique index a conflicting row matches on. */
  conflict: readonly KeyOf<T>[];
  /** Columns to overwrite on a conflict. Defaults to every given column but the conflict's. */
  update?: readonly KeyOf<T>[];
}

type Values = Readonly<Record<string, unknown>>;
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

  /** Rows matching `where`, sorted, limited and with relations as asked. */
  async find<const W extends WithOption<T> = NoRelations>(
    options: FindOptions<T, W> = {},
  ): Promise<Loaded<T, W>[]> {
    const rows = await this.rows(this.statements.select(options));
    if (options.with !== undefined) {
      await loadRelations(this, rows, options.with);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- rows were read column by column, and relations attached by name.
    return rows as Loaded<T, W>[];
  }

  /** The first row matching, or undefined. */
  async findOne<const W extends WithOption<T> = NoRelations>(
    options: Omit<FindOptions<T, W>, 'limit'> = {},
  ): Promise<Loaded<T, W> | undefined> {
    return (await this.find({ ...options, limit: 1 })).at(0);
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

  /** Inserts rows, in as few statements as their columns allow, and returns them in order. */
  async insertMany(values: readonly Insert<T>[]): Promise<Row<T>[]> {
    const rows = values.map((value) => this.insertValues(value));
    const result: Row<T>[] = [];
    let start = 0;
    while (start < rows.length) {
      const shape = shapeOf(rows[start]);
      let end = start + 1;
      while (end < rows.length && shapeOf(rows[end]) === shape) {
        end += 1;
      }
      const statement = this.statements.returning(
        this.statements.insert(rows.slice(start, end)),
      );
      result.push(...(await this.rows(statement)));
      start = end;
    }
    return result;
  }

  /** Inserts a row, or updates the one it conflicts with, and returns it. */
  async upsert(values: Insert<T>, options: UpsertOptions<T>): Promise<Row<T>> {
    const row = this.insertValues(values);
    const conflict = new Set<string>(options.conflict);
    const update =
      options.update ??
      row.map(([key]) => key).filter((key) => !conflict.has(key));
    const stored = (
      await this.rows(this.statements.upsert(row, options.conflict, update))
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
    const given = new Set(set.map(([key]) => key));
    for (const key of metaOf(this.table).keys) {
      const onUpdate = columnOf(this.table, key).config.onUpdate;
      if (onUpdate !== undefined && !given.has(key)) {
        set.push([key, onUpdate()]);
      }
    }
    return this.rows(this.statements.update(guarded(where, 'update'), set));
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

  async rows(query: Q): Promise<Row<T>[]> {
    const { rows } = await this.executor.query(query);
    return rows.map((raw) => this.fromDriver(raw));
  }

  private fromDriver(raw: Values): Row<T> {
    const row: Record<string, unknown> = {};
    for (const key of metaOf(this.table).keys) {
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

function shapeOf(row: readonly [string, unknown][]): string {
  return row.map(([key]) => key).join('\0');
}

function guarded(where: Values, action: string): Values {
  if (Object.values(where).every((value) => value === undefined)) {
    throw new TypeError(
      `${action}() needs a where that names the rows; to ${action} every row, write the query with sql.`,
    );
  }
  return where;
}
