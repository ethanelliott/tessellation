import type { QueryDialect, SqlFragment } from './dialect.js';
import { compileRows } from './live-rows.js';
import { DATABASE_TIME } from './row-values.js';
import { sliced } from './sliced.js';
import {
  type AnyTable,
  checkComparable,
  columnName,
  columnOf,
  metaOf,
  type TableMeta,
  tableName,
} from './table.js';
import { inScope, ne, searchRank } from './where.js';

/** A vector column, and the vector to compare it with. */
export interface Nearest {
  readonly key: string;
  readonly to: readonly number[];
}

export const DISTANCE = 'nearest:distance';

export interface SelectParts {
  readonly distinct?: boolean | undefined;
  readonly columns?: readonly string[] | undefined;
  readonly where?: Readonly<Record<string, unknown>> | undefined;
  readonly orderBy?: Readonly<Record<string, unknown>> | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  /** Columns to read again as `preciseAlias()`, where the dialect can. */
  readonly precise?: readonly string[] | undefined;
  readonly forUpdate?: true | 'skip locked' | 'nowait' | undefined;
  readonly withDeleted?: boolean | undefined;
  /** Sorts by how well rows match this search, before `orderBy`. */
  readonly rankBy?: string | undefined;
  /** Reads and sorts by the distance to a vector, as `DISTANCE`. */
  readonly nearest?: Nearest | undefined;
}

export interface UpdateParts {
  readonly where: Readonly<Record<string, unknown>>;
  readonly set: readonly [string, unknown][];
  readonly increments: readonly [string, unknown][];
  readonly withDeleted?: boolean;
}

export interface UpsertParts {
  readonly conflict: readonly string[];
  /** Columns to overwrite with the inserted values on a conflict. */
  readonly update: readonly string[];
  /** Columns to set to other values on a conflict. */
  readonly set: readonly [string, unknown][];
  /** Columns to add to on a conflict. */
  readonly increments: readonly [string, unknown][];
}

export function preciseAlias(key: string): string {
  return `precise:${key}`;
}

const columnTexts = new WeakMap<object, WeakMap<TableMeta, string>>();

function allColumns<Q extends SqlFragment>(
  table: AnyTable,
  dialect: QueryDialect<Q>,
): Q {
  const meta = metaOf(table);
  let texts = columnTexts.get(dialect);
  if (texts === undefined) {
    texts = new WeakMap();
    columnTexts.set(dialect, texts);
  }
  let text = texts.get(meta);
  if (text === undefined) {
    ({ text } = listColumns(table, dialect, meta.keys));
    texts.set(meta, text);
  }
  return dialect.sql.unsafe(text);
}

function listColumns<Q extends SqlFragment>(
  table: AnyTable,
  { sql }: QueryDialect<Q>,
  keys: readonly string[],
): Q {
  return sql.join(
    keys.map((key) => sql.identifier(columnName(columnOf(table, key)))),
  );
}

export class Statements<Q extends SqlFragment> {
  private readonly name: Q;

  constructor(
    readonly table: AnyTable,
    readonly dialect: QueryDialect<Q>,
    readonly withDeleted = false,
  ) {
    this.name = dialect.sql.identifier(tableName(table));
  }

  get columns(): Q {
    return allColumns(this.table, this.dialect);
  }

  select(parts: SelectParts): Q {
    const { sql } = this.dialect;
    const columns =
      parts.columns === undefined
        ? this.columns
        : this.columnList(parts.columns);
    const selected = sql.join([
      columns,
      ...this.preciseColumns(parts.precise ?? []),
      ...this.distanceColumn(parts.nearest),
    ]);
    const kind = sql.unsafe(
      parts.distinct === true ? 'select distinct' : 'select',
    );
    let query = sql`${kind} ${selected} from ${this.name}${this.where(parts.where, parts.withDeleted)}`;
    const terms = this.orderTerms(parts);
    if (terms.length > 0) {
      query = sql`${query} order by ${sql.join(terms)}`;
    }
    if (parts.limit !== undefined || parts.offset !== undefined) {
      query = sliced(this.dialect, query, {
        limit: parts.limit,
        offset: parts.offset ?? 0,
        nearest: parts.nearest !== undefined,
      });
    }
    return parts.forUpdate === undefined || this.dialect.rowLocks === false
      ? query
      : sql`${query} for update${sql.unsafe(waiting(parts.forUpdate))}`;
  }

  count(where: Readonly<Record<string, unknown>> | undefined): Q {
    return this.dialect
      .sql`select count(*) as count from ${this.name}${this.where(where)}`;
  }

  exists(where: Readonly<Record<string, unknown>> | undefined): Q {
    const { sql, slice } = this.dialect;
    const query = sql`select 1 as found from ${this.name}${this.where(where)}`;
    return slice === undefined
      ? sql`${query} limit 1`
      : slice(query, { limit: 1 });
  }

  insert(rows: readonly (readonly [string, unknown][])[]): Q {
    this.refuseView();
    const { sql, writes } = this.dialect;
    const first = rows.at(0);
    if (first === undefined || first.length === 0) {
      return writes === undefined
        ? sql`insert into ${this.name} default values`
        : writes.insertDefaults(this.name, this.identifier(this.writable()));
    }
    const names = sql.join(
      first.map(([key]) =>
        sql.identifier(columnName(columnOf(this.table, key))),
      ),
    );
    const values = sql.join(
      rows.map(
        (row) =>
          sql`(${sql.join(row.map(([key, value]) => this.value(key, value)))})`,
      ),
    );
    return sql`insert into ${this.name} (${names}) values ${values}`;
  }

  private writable(): string {
    const { keys } = metaOf(this.table);
    return (
      keys.find(
        (key) => columnOf(this.table, key).config.generated === undefined,
      ) ?? keys[0]
    );
  }

  returning(query: Q, keys?: readonly string[]): Q {
    const { sql, writes } = this.dialect;
    return writes === undefined
      ? sql`${query} returning ${keys === undefined ? this.columns : this.columnList(keys)}`
      : writes.returning(
          query,
          (keys ?? metaOf(this.table).keys).map((key) => {
            const { config } = columnOf(this.table, key);
            const name = columnName(columnOf(this.table, key));
            return { name, identifier: sql.identifier(name), config };
          }),
        );
  }

  insertOrIgnore(
    rows: readonly (readonly [string, unknown][])[],
    conflict: readonly string[] | undefined,
  ): Q {
    const { sql } = this.dialect;
    const insert = this.insert(rows);
    if (rows[0]?.length === 0 || this.dialect.writes !== undefined) {
      return insert;
    }
    const target =
      conflict === undefined
        ? sql.unsafe('')
        : sql` (${this.columnList(conflict)})`;
    return sql`${insert} on conflict${target} do nothing`;
  }

  upsert(
    rows: readonly (readonly [string, unknown][])[],
    { conflict, update, set, increments }: UpsertParts,
  ): Q {
    const { sql, writes } = this.dialect;
    const overwritten = update.length > 0 ? update : conflict.slice(0, 1);
    const assignments = [
      ...overwritten.map((key) => {
        const name = this.identifier(key);
        return sql`${name} = excluded.${name}`;
      }),
      ...this.assignments(set),
      ...increments.map(([key, amount]) => {
        const name = this.identifier(key);
        return sql`${name} = ${this.name}.${name} + ${this.value(key, amount)}`;
      }),
    ];
    const condition =
      metaOf(this.table).scoped.length === 0
        ? undefined
        : sql`1 = 1${inScope(this, this.name)}`;
    if (writes === undefined) {
      const where =
        condition === undefined ? sql.unsafe('') : sql` where ${condition}`;
      return sql`${this.insert(rows)} on conflict (${this.columnList(conflict)}) do update set ${sql.join(assignments)}${where}`;
    }
    this.refuseView();
    return writes.upsert({
      table: this.name,
      columns: (rows[0] ?? []).map(([key, value]) => ({
        name: this.identifier(key),
        value: this.value(key, value),
      })),
      conflict: conflict.map((key) => this.identifier(key)),
      setsConflict: overwritten.some((key) => conflict.includes(key)),
      assignments,
      condition,
    });
  }

  update({ where, set, increments, withDeleted }: UpdateParts): Q {
    this.refuseView();
    const { sql } = this.dialect;
    const assignments = [
      ...increments.map(([key, amount]) => {
        const name = this.identifier(key);
        return sql`${name} = ${name} + ${this.value(key, amount)}`;
      }),
      ...this.assignments(set),
    ];
    return sql`update ${this.name} set ${sql.join(assignments)}${this.where(where, withDeleted)}`;
  }

  refresh(concurrently: boolean): Q {
    const { sql } = this.dialect;
    if (metaOf(this.table).view?.materialized !== true) {
      throw new TypeError(
        `${tableName(this.table)} is not a materialized view, so it is never out of date.`,
      );
    }
    return this.dialect.writes === undefined
      ? sql`refresh materialized view ${sql.unsafe(concurrently ? 'concurrently ' : '')}${this.name}`
      : this.dialect.writes.refresh(this.name, concurrently);
  }

  delete(where: Readonly<Record<string, unknown>>): Q {
    this.refuseView();
    return this.dialect.sql`delete from ${this.name}${this.where(where, true)}`;
  }

  distance({ key, to }: Nearest): Q {
    const { config } = columnOf(this.table, key);
    if (config.kind !== 'vector') {
      throw new TypeError(
        `nearest() takes a vector column, and ${key} is ${config.kind}.`,
      );
    }
    return this.dialect.distance(
      config,
      this.identifier(key),
      this.dialect.toDriver(config, to),
    );
  }

  near(
    nearest: Nearest,
    within: number | undefined,
  ): Readonly<Record<string, unknown>> {
    const { sql } = this.dialect;
    const { key } = nearest;
    const distance = this.distance(nearest);
    return {
      [key]: ne(null),
      ...(within === undefined ? {} : { sql: sql`${distance} <= ${within}` }),
    };
  }

  private refuseView(): void {
    if (metaOf(this.table).view !== undefined) {
      throw new TypeError(
        `${tableName(this.table)} is a view, so it cannot be written.`,
      );
    }
  }

  private distanceColumn(nearest: Nearest | undefined): Q[] {
    const { sql } = this.dialect;
    return nearest === undefined
      ? []
      : [sql`${this.distance(nearest)} as ${sql.identifier(DISTANCE)}`];
  }

  private orderTerms({ orderBy = {}, rankBy, nearest }: SelectParts): Q[] {
    const { sql } = this.dialect;
    const terms = Object.entries(orderBy)
      .filter(([, direction]) => direction !== undefined)
      .map(([key, direction]) => {
        if (direction !== 'asc' && direction !== 'desc') {
          throw new TypeError(`orderBy.${key} must be asc or desc.`);
        }
        checkComparable(this.table, key);
        return sql`${this.identifier(key)} ${sql.unsafe(direction)}`;
      });
    if (nearest !== undefined) {
      return [sql`${sql.identifier(DISTANCE)} asc nulls last`];
    }
    return rankBy === undefined
      ? terms
      : [sql`${searchRank(rankBy, this)} desc`, ...terms];
  }

  private assignments(set: readonly [string, unknown][]): Q[] {
    return set.map(
      ([key, value]) =>
        this.dialect.sql`${this.identifier(key)} = ${this.value(key, value)}`,
    );
  }

  private preciseColumns(keys: readonly string[]): Q[] {
    const { sql } = this.dialect;
    return keys.flatMap((key) => {
      const { config } = columnOf(this.table, key);
      const precise = this.dialect.preciseColumn?.(
        config,
        this.identifier(key),
      );
      return precise === undefined
        ? []
        : [sql`${precise} as ${sql.identifier(preciseAlias(key))}`];
    });
  }

  private columnList(keys: readonly string[]): Q {
    return listColumns(this.table, this.dialect, keys);
  }

  private identifier(key: string): Q {
    return this.dialect.sql.identifier(columnName(columnOf(this.table, key)));
  }

  private value(key: string, value: unknown): Q {
    const { dialect } = this;
    const { config } = columnOf(this.table, key);
    return value === DATABASE_TIME
      ? dialect.sql.unsafe(dialect.nowFor?.(config) ?? dialect.now)
      : dialect.sql`${dialect.toDriver(config, value)}`;
  }

  private where(
    where: Readonly<Record<string, unknown>> | undefined,
    withDeleted = this.withDeleted,
  ): Q {
    const { table, dialect } = this;
    const { sql } = dialect;
    const condition = compileRows(where, { table, dialect, withDeleted });
    return condition === undefined ? sql.unsafe('') : sql` where ${condition}`;
  }
}

export function checkDistinct(
  options: Pick<SelectParts, 'distinct' | 'orderBy' | 'forUpdate'> & {
    readonly select?: readonly string[] | undefined;
    readonly with?: object | undefined;
  },
): void {
  if (options.distinct !== true) {
    return;
  }
  if (options.with !== undefined || options.forUpdate !== undefined) {
    throw new TypeError('distinct cannot be combined with with or forUpdate.');
  }
  const { select } = options;
  const unread = Object.keys(options.orderBy ?? {}).find(
    (key) => select !== undefined && !select.includes(key),
  );
  if (unread !== undefined) {
    throw new TypeError(
      `distinct rows can only be sorted by columns in select, not ${unread}.`,
    );
  }
}

function waiting(lock: unknown): string {
  switch (lock) {
    case true:
      return '';
    case 'skip locked':
    case 'nowait':
      return ` ${lock}`;
    default:
      throw new TypeError(
        `forUpdate must be true, "skip locked" or "nowait", not ${String(lock)}.`,
      );
  }
}
