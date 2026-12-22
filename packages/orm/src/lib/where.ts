import type { ListOperator, QueryDialect, SqlFragment } from './dialect.js';
import {
  type AnyTable,
  columnName,
  columnOf,
  type ColumnsOf,
  type Row,
} from './table.js';

type Operator =
  | ListOperator
  | '='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'in'
  | 'like'
  | 'ilike'
  | 'between';

/** A comparison in a `where`, from `gt()`, `anyOf()` and the like. */
export class Condition<T> {
  declare readonly phantom: T;

  constructor(
    readonly operator: Operator,
    readonly operands: readonly unknown[],
  ) {}
}

/** Equal to `value`. A plain value in `where` means the same. */
export const eq = <T>(value: T): Condition<T> => new Condition('=', [value]);
/** Not equal to `value`; `ne(null)` means is not null. */
export const ne = <T>(value: T): Condition<NonNullable<T>> =>
  new Condition('<>', [value]);
export const gt = <T>(value: T): Condition<T> => new Condition('>', [value]);
export const gte = <T>(value: T): Condition<T> => new Condition('>=', [value]);
export const lt = <T>(value: T): Condition<T> => new Condition('<', [value]);
export const lte = <T>(value: T): Condition<T> => new Condition('<=', [value]);
/** Between `low` and `high`, inclusive. */
export const between = <T>(low: T, high: T): Condition<T> =>
  new Condition('between', [low, high]);
/** Equal to any of `values`; none matches an empty list. */
export const anyOf = <T>(values: readonly T[]): Condition<T> =>
  new Condition('in', values);
/** Matches a pattern, `%` for any text and `_` for any character. */
export const like = (pattern: string): Condition<string> =>
  new Condition('like', [pattern]);
/** An array column that holds every one of `values`. */
export const contains = <const T>(values: readonly T[]): Condition<T[]> =>
  new Condition('contains', [values]);
/** An array column that holds at least one of `values`. */
export const overlaps = <const T>(values: readonly T[]): Condition<T[]> =>
  new Condition('overlaps', [values]);
/** `like`, ignoring case. */
export const ilike = (pattern: string): Condition<string> =>
  new Condition('ilike', [pattern]);

type Match<V> = V | Condition<NonNullable<V>> | (null extends V ? null : never);

/**
 * Conditions on a table's columns, all of which must hold, combined with
 * `and`, `or` and `not`. `sql` adds a condition written with the database's
 * `sql` tag, with column names as the database has them:
 * `{ sql: sql\`length(title) > ${10}\` }`.
 */
export type Where<T extends AnyTable> = {
  [K in keyof ColumnsOf<T>]?: Match<Row<T>[K]>;
} & {
  and?: readonly Where<T>[];
  or?: readonly Where<T>[];
  not?: Where<T>;
  sql?: SqlFragment;
};

interface Context<Q extends SqlFragment> {
  readonly table: AnyTable;
  readonly dialect: QueryDialect<Q>;
}

export function compileWhere<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>>,
  table: AnyTable,
  dialect: QueryDialect<Q>,
): Q | undefined {
  return compile(where, { table, dialect });
}

function compile<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>>,
  context: Context<Q>,
): Q | undefined {
  const { sql } = context.dialect;
  const parts: Q[] = [];
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) {
      continue;
    }
    if (key === 'and' || key === 'or') {
      const nested = combine(value, key, context);
      if (nested !== undefined) {
        parts.push(nested);
      }
    } else if (key === 'sql') {
      parts.push(sql`(${asFragment(value)})`);
    } else if (key === 'not') {
      const inner = compile(asWhere(value), context);
      parts.push(inner === undefined ? sql`1 = 0` : sql`not (${inner})`);
    } else {
      parts.push(compare(key, value, context));
    }
  }
  return parts.length === 0 ? undefined : sql.join(parts, sql` and `);
}

function combine<Q extends SqlFragment>(
  value: unknown,
  joiner: 'and' | 'or',
  context: Context<Q>,
): Q | undefined {
  const { sql } = context.dialect;
  const parts = asList(value, joiner).map(
    (item: unknown) =>
      compile(asWhere(item), context) ??
      sql.unsafe(joiner === 'and' ? '1 = 1' : '1 = 0'),
  );
  if (parts.length === 0) {
    return joiner === 'and' ? undefined : sql`1 = 0`;
  }
  return sql`(${sql.join(parts, sql.unsafe(` ${joiner} `))})`;
}

function compare<Q extends SqlFragment>(
  key: string,
  value: unknown,
  { table, dialect }: Context<Q>,
): Q {
  const { sql } = dialect;
  const column = columnOf(table, key);
  const name = sql.identifier(columnName(column));
  const driver = (operand: unknown): unknown =>
    dialect.toDriver(column.config, operand);
  if (!(value instanceof Condition)) {
    return value === null
      ? sql`${name} is null`
      : sql`${name} = ${driver(value)}`;
  }
  const { operator, operands } = value;
  const [first, second] = operands;
  switch (operator) {
    case 'in':
      return operands.length === 0
        ? sql`1 = 0`
        : sql`${name} in (${sql.join(operands.map((item) => sql`${driver(item)}`))})`;
    case 'between':
      return sql`${name} between ${driver(first)} and ${driver(second)}`;
    case 'contains':
    case 'overlaps':
      if (column.config.kind !== 'array') {
        throw new TypeError(`${operator}() is for array columns, not ${key}.`);
      }
      return dialect.compareLists(operator, name, driver(first));
    case 'ilike':
      return sql`lower(${name}) like lower(${first})`;
    case '<>':
      return first === null
        ? sql`${name} is not null`
        : sql`${name} <> ${driver(first)}`;
    default:
      return first === null && operator === '='
        ? sql`${name} is null`
        : sql`${name} ${sql.unsafe(operator)} ${driver(first)}`;
  }
}

export function namesRows(where: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(where).some(([key, value]) => {
    if (value === undefined) {
      return false;
    }
    if (key === 'and') {
      return asList(value, key).some((item) => namesRows(asWhere(item)));
    }
    if (key === 'or') {
      return asList(value, key).every((item) => namesRows(asWhere(item)));
    }
    return true;
  });
}

function asList(value: unknown, joiner: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`where.${joiner} takes a list of conditions.`);
  }
  return value;
}

function asFragment(value: unknown): SqlFragment {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('text' in value) ||
    !('values' in value)
  ) {
    throw new TypeError('where.sql takes a query written with the sql tag.');
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- checked to have a query's text and values above.
  return value as SqlFragment;
}

function asWhere(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('A where is an object of conditions.');
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- checked to be a plain object above.
  return value as Readonly<Record<string, unknown>>;
}
