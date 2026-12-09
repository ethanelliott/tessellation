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
  readonly columns?: readonly string[] | undefined;
  readonly where?: Readonly<Record<string, unknown>> | undefined;
  readonly orderBy?: Readonly<Record<string, unknown>> | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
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
    let query = sql`select ${columns} from ${this.name}${this.where(parts.where)}`;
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
    return query;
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

  upsert(
    row: readonly [string, unknown][],
    conflict: readonly string[],
    update: readonly string[],
  ): Q {
    const { sql } = this.dialect;
    const identifier = (key: string): Q =>
      sql.identifier(columnName(columnOf(this.table, key)));
    const assignments = (update.length > 0 ? update : conflict.slice(0, 1)).map(
      (key) => sql`${identifier(key)} = excluded.${identifier(key)}`,
    );
    return this.returning(
      sql`${this.insert([row])} on conflict (${sql.join(conflict.map(identifier))}) do update set ${sql.join(assignments)}`,
    );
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
      ...set.map(
        ([key, value]) =>
          sql`${this.identifier(key)} = ${this.value(key, value)}`,
      ),
    ];
    return this.returning(
      sql`update ${this.name} set ${sql.join(assignments)}${this.where(where)}`,
    );
  }

  delete(where: Readonly<Record<string, unknown>>): Q {
    return this.dialect.sql`delete from ${this.name}${this.where(where)}`;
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
