import type { ColumnConfig } from './columns.js';
import { comparison, type Match } from './comparison.js';
import type { QueryDialect, SqlFragment } from './dialect.js';
import { compileRows } from './live-rows.js';
import { settleValues } from './settle-where.js';
import { sliced } from './sliced.js';
import {
  type AnyTable,
  columnName,
  columnOf,
  type ColumnsOf,
  type Row,
  tableName,
} from './table.js';
import { compareColumn, type Scope, type Where } from './where.js';

type AggregateFunction = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** A value computed over a group of rows, from `count()`, `sum()` and the like. */
export class Aggregate<
  F extends AggregateFunction = AggregateFunction,
  K extends string | undefined = string | undefined,
> {
  constructor(
    readonly fn: F,
    readonly column: K,
    readonly distinct = false,
  ) {}
}

/** How many rows, or with a column, how many rows where it is not null. */
export function count(): Aggregate<'count', undefined>;
export function count<const K extends string>(column: K): Aggregate<'count', K>;
export function count(column?: string): Aggregate<'count'> {
  return new Aggregate('count', column);
}
/** How many different values a column has, not counting null. */
export const countDistinct = <const K extends string>(
  column: K,
): Aggregate<'count', K> => new Aggregate('count', column, true);
/** The total of a column; null when no row has a value. */
export const sum = <const K extends string>(column: K): Aggregate<'sum', K> =>
  new Aggregate('sum', column);
/** The mean of a column; null when no row has a value. */
export const avg = <const K extends string>(column: K): Aggregate<'avg', K> =>
  new Aggregate('avg', column);
/** The smallest value of a column; null when no row has a value. */
export const min = <const K extends string>(column: K): Aggregate<'min', K> =>
  new Aggregate('min', column);
/** The largest value of a column; null when no row has a value. */
export const max = <const K extends string>(column: K): Aggregate<'max', K> =>
  new Aggregate('max', column);

type KeyOf<T extends AnyTable> = keyof ColumnsOf<T> & string;

type SumOf<V> = V extends bigint ? bigint : V extends string ? string : number;

type AggregateValue<T extends AnyTable, A> =
  A extends Aggregate<'count'>
    ? number
    : A extends Aggregate<'avg'>
      ? number | null
      : A extends Aggregate<'sum', infer K extends KeyOf<T>>
        ? SumOf<NonNullable<Row<T>[K]>> | null
        : A extends Aggregate<'min' | 'max', infer K extends KeyOf<T>>
          ? Row<T>[K] | null
          : never;

/** Aggregates by the name they are returned under, over the columns of `T`. */
export type Aggregates<T extends AnyTable> = Readonly<
  Record<string, Aggregate<AggregateFunction, KeyOf<T> | undefined>>
>;

/** One row of an aggregate: the grouped columns, then each aggregate. */
export type AggregateRow<
  T extends AnyTable,
  G extends KeyOf<T>,
  A extends Aggregates<T>,
> = { [K in G]: Row<T>[K] } & {
  -readonly [K in keyof A]: AggregateValue<T, A[K]>;
};

export interface AggregateOptions<
  T extends AnyTable,
  G extends KeyOf<T>,
  A extends Aggregates<T>,
> {
  where?: Where<T>;
  /** Columns to group rows by; without any, the aggregates cover every row. */
  groupBy?: readonly G[];
  /** The aggregates to compute, by the name each is returned under. */
  select: A;
  /**
   * Keeps only the groups whose grouped columns and aggregates all match:
   * `{ total: gt(100) }`. To choose which rows are counted, use `where`.
   */
  having?: { [K in G | keyof A]?: Match<AggregateRow<T, G, A>[K]> };
  /** Grouped columns and aggregates to sort by: `{ total: 'desc' }`. */
  orderBy?: Partial<Record<G | keyof A, 'asc' | 'desc'>>;
  limit?: number;
}

interface AnyAggregateOptions {
  readonly where?: Readonly<Record<string, unknown>> | undefined;
  readonly groupBy?: readonly string[] | undefined;
  readonly select: Aggregates<AnyTable>;
  readonly having?: Readonly<Record<string, unknown>> | undefined;
  readonly orderBy?: Readonly<Record<string, unknown>> | undefined;
  readonly limit?: number | undefined;
}

export class AggregateQuery<Q extends SqlFragment> {
  private readonly table: AnyTable;
  private readonly dialect: QueryDialect<Q>;

  constructor(private readonly scope: Scope<Q>) {
    this.table = scope.table;
    this.dialect = scope.dialect;
  }

  statement(options: AnyAggregateOptions): Q {
    const { sql } = this.dialect;
    const groupBy = options.groupBy ?? [];
    const aliases = new Set<string>(groupBy);
    const selected = [
      ...groupBy.map(
        (key) => sql`${this.column(key)} as ${sql.identifier(key)}`,
      ),
      ...Object.entries(options.select).map(([alias, aggregate]) => {
        if (aliases.has(alias)) {
          throw new TypeError(`aggregate() selects ${alias} twice.`);
        }
        aliases.add(alias);
        return sql`${this.selected(aggregate)} as ${sql.identifier(alias)}`;
      }),
    ];
    if (selected.length === 0) {
      throw new TypeError('aggregate() needs something to select.');
    }
    const condition = compileRows(options.where, this.scope);
    let query = sql`select ${sql.join(selected)} from ${sql.identifier(tableName(this.table))}`;
    if (condition !== undefined) {
      query = sql`${query} where ${condition}`;
    }
    if (groupBy.length > 0) {
      query = sql`${query} group by ${sql.join(groupBy.map((key) => this.column(key)))}`;
    }
    const having = this.having(options);
    if (having.length > 0) {
      query = sql`${query} having ${sql.join(having, sql` and `)}`;
    }
    const order = Object.entries(options.orderBy ?? {}).filter(
      ([, direction]) => direction !== undefined,
    );
    if (order.length > 0) {
      query = sql`${query} order by ${sql.join(order.map(([alias, direction]) => this.orderTerm(alias, direction, aliases)))}`;
    }
    return options.limit === undefined
      ? query
      : sliced(this.dialect, query, { limit: options.limit });
  }

  private selected(aggregate: Aggregate): Q {
    const expression = this.expression(aggregate);
    const { fn, column } = aggregate;
    return column === undefined || fn === 'count' || fn === 'avg'
      ? expression
      : (this.dialect.exactNumber?.(
          columnOf(this.table, column).config,
          expression,
        ) ?? expression);
  }

  private having(options: AnyAggregateOptions): Q[] {
    const { dialect } = this;
    return Object.entries(settleValues(options.having ?? {})).map(
      ([key, value]) => {
        if (options.groupBy?.includes(key) === true) {
          return compareColumn(columnOf(this.table, key), value, {
            dialect,
            key,
            name: this.column(key),
          });
        }
        if (!Object.hasOwn(options.select, key)) {
          throw new TypeError(
            `aggregate() can only filter groups by what it selects, not ${key}.`,
          );
        }
        const aggregate = options.select[key];
        return comparison(this.expression(aggregate), value, {
          dialect,
          key,
          driver: (operand) => this.operand(aggregate, operand),
        });
      },
    );
  }

  private operand({ fn, column }: Aggregate, value: unknown): unknown {
    if (fn === 'count') {
      return value;
    }
    const { config } = columnOf(this.table, column ?? '');
    if (fn === 'avg') {
      return Number(value) * this.averageUnits(config);
    }
    return this.dialect.toDriver(
      fn === 'sum' ? unbounded(config) : config,
      value,
    );
  }

  private averageUnits(column: ColumnConfig): number {
    return this.dialect.averageUnits?.(column) ?? 1;
  }

  row(
    raw: Readonly<Record<string, unknown>>,
    options: AnyAggregateOptions,
  ): Record<string, unknown> {
    const row: Record<string, unknown> = {};
    for (const key of options.groupBy ?? []) {
      row[key] = this.fromDriver(key, raw[key]);
    }
    for (const [alias, aggregate] of Object.entries(options.select)) {
      row[alias] = this.value(aggregate, raw[alias]);
    }
    return row;
  }

  private value(aggregate: Aggregate, value: unknown): unknown {
    if (aggregate.fn === 'count') {
      return Number(value ?? 0);
    }
    if (value === null || value === undefined) {
      return null;
    }
    const column = columnOf(this.table, aggregate.column ?? '');
    if (aggregate.fn === 'avg') {
      return Number(value) / this.averageUnits(column.config);
    }
    if (aggregate.fn === 'sum' && column.config.kind !== 'decimal') {
      return column.config.kind === 'bigint' ? toBigInt(value) : Number(value);
    }
    return this.dialect.fromDriver(column.config, value);
  }

  private fromDriver(key: string, value: unknown): unknown {
    return value === null || value === undefined
      ? null
      : this.dialect.fromDriver(columnOf(this.table, key).config, value);
  }

  private expression(aggregate: Aggregate): Q {
    const { sql } = this.dialect;
    if (!(aggregate instanceof Aggregate)) {
      throw new TypeError(
        'aggregate() selects aggregates such as count() or sum().',
      );
    }
    if (aggregate.column === undefined) {
      if (aggregate.fn !== 'count') {
        throw new TypeError(`${aggregate.fn}() needs a column.`);
      }
      return sql`count(*)`;
    }
    const distinct = sql.unsafe(aggregate.distinct ? 'distinct ' : '');
    return sql`${sql.unsafe(aggregate.fn)}(${distinct}${this.column(aggregate.column)})`;
  }

  private orderTerm(
    alias: string,
    direction: unknown,
    aliases: ReadonlySet<string>,
  ): Q {
    const { sql } = this.dialect;
    if (!aliases.has(alias)) {
      throw new TypeError(
        `aggregate() can only sort by what it selects, not ${alias}.`,
      );
    }
    if (direction !== 'asc' && direction !== 'desc') {
      throw new TypeError(`orderBy.${alias} must be asc or desc.`);
    }
    return sql`${sql.identifier(alias)} ${sql.unsafe(direction)}`;
  }

  private column(key: string): Q {
    return this.dialect.sql.identifier(columnName(columnOf(this.table, key)));
  }
}

function unbounded(column: ColumnConfig): ColumnConfig {
  return column.decimal === undefined
    ? column
    : { ...column, decimal: { ...column.decimal, precision: Infinity } };
}

function toBigInt(value: unknown): bigint {
  if (
    typeof value === 'bigint' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return BigInt(value);
  }
  throw new TypeError('The database returned a sum that is not a number.');
}
