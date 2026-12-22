import type { QueryDialect, SqlFragment } from './dialect.js';
import {
  type AnyTable,
  columnName,
  columnOf,
  metaOf,
  tableName,
} from './table.js';
import { compileWhere } from './where.js';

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
}

export interface UpsertParts {
  readonly conflict: readonly string[];
  /** Columns to overwrite with the inserted values on a conflict. */
  readonly update: readonly string[];
  /** Columns to set to other values on a conflict. */
  readonly set: readonly [string, unknown][];
}

export function preciseAlias(key: string): string {
  return `precise:${key}`;
}

export class Statements<Q extends SqlFragment> {
  private readonly name: Q;

  constructor(
    private readonly table: AnyTable,
    private readonly dialect: QueryDialect<Q>,
  ) {
    this.name = dialect.sql.identifier(tableName(table));
  }

  get columns(): Q {
    return this.columnList(metaOf(this.table).keys);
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
    ]);
    const kind = sql.unsafe(
      parts.distinct === true ? 'select distinct' : 'select',
    );
    let query = sql`${kind} ${selected} from ${this.name}${this.where(parts.where)}`;
    const order = Object.entries(parts.orderBy ?? {}).filter(
      ([, direction]) => direction !== undefined,
    );
    if (order.length > 0) {
      const terms = order.map(([key, direction]) => {
        if (direction !== 'asc' && direction !== 'desc') {
          throw new TypeError(`orderBy.${key} must be asc or desc.`);
        }
        const name = sql.identifier(columnName(columnOf(this.table, key)));
        return sql`${name} ${sql.unsafe(direction)}`;
      });
      query = sql`${query} order by ${sql.join(terms)}`;
    }
    if (parts.limit !== undefined || parts.offset !== undefined) {
      const limit =
        parts.limit === undefined
          ? sql.unsafe(this.dialect.noLimit)
          : sql`${count(parts.limit, 'limit')}`;
      query = sql`${query} limit ${limit} offset ${count(parts.offset ?? 0, 'offset')}`;
    }
    return parts.forUpdate === undefined || this.dialect.rowLocks === false
      ? query
      : sql`${query} for update${sql.unsafe(waiting(parts.forUpdate))}`;
  }

  count(where: Readonly<Record<string, unknown>> | undefined): Q {
    return this.dialect
      .sql`select count(*) as count from ${this.name}${this.where(where)}`;
  }

  exists(where: Readonly<Record<string, unknown>>): Q {
    return this.dialect
      .sql`select 1 as found from ${this.name}${this.where(where)} limit 1`;
  }

  insert(rows: readonly (readonly [string, unknown][])[]): Q {
    const { sql } = this.dialect;
    const first = rows.at(0);
    if (first === undefined || first.length === 0) {
      return sql`insert into ${this.name} default values`;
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

  returning(query: Q): Q {
    return this.dialect.sql`${query} returning ${this.columns}`;
  }

  insertOrIgnore(
    rows: readonly (readonly [string, unknown][])[],
    conflict: readonly string[] | undefined,
  ): Q {
    const { sql } = this.dialect;
    const insert = this.insert(rows);
    if (rows[0]?.length === 0) {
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
    { conflict, update, set }: UpsertParts,
  ): Q {
    const { sql } = this.dialect;
    const overwritten = update.length > 0 ? update : conflict.slice(0, 1);
    const assignments = [
      ...overwritten.map((key) => {
        const name = this.identifier(key);
        return sql`${name} = excluded.${name}`;
      }),
      ...this.assignments(set),
    ];
    return sql`${this.insert(rows)} on conflict (${this.columnList(conflict)}) do update set ${sql.join(assignments)}`;
  }

  update(
    where: Readonly<Record<string, unknown>>,
    set: readonly [string, unknown][],
    increments: readonly [string, unknown][] = [],
  ): Q {
    const { sql } = this.dialect;
    const assignments = [
      ...increments.map(([key, amount]) => {
        const name = this.identifier(key);
        return sql`${name} = ${name} + ${this.value(key, amount)}`;
      }),
      ...this.assignments(set),
    ];
    return this.returning(
      sql`update ${this.name} set ${sql.join(assignments)}${this.where(where)}`,
    );
  }

  delete(where: Readonly<Record<string, unknown>>): Q {
    return this.dialect.sql`delete from ${this.name}${this.where(where)}`;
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
    return this.dialect.sql.join(keys.map((key) => this.identifier(key)));
  }

  private identifier(key: string): Q {
    return this.dialect.sql.identifier(columnName(columnOf(this.table, key)));
  }

  private value(key: string, value: unknown): Q {
    const column = columnOf(this.table, key);
    return this.dialect.sql`${this.dialect.toDriver(column.config, value)}`;
  }

  private where(where: Readonly<Record<string, unknown>> | undefined): Q {
    const { sql } = this.dialect;
    const condition =
      where === undefined
        ? undefined
        : compileWhere(where, this.table, this.dialect);
    return condition === undefined ? sql.unsafe('') : sql` where ${condition}`;
  }
}

function count(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(
      `${name} must be a whole number of 0 or more, not ${value}.`,
    );
  }
  return value;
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
