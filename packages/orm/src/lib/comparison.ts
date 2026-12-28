import type { ListOperator, QueryDialect, SqlFragment } from './dialect.js';

type Operator =
  | ListOperator
  | 'absent'
  | '='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'in'
  | 'like'
  | 'ilike'
  | 'between'
  | 'matching'
  | 'containing';

/** A comparison in a `where`, from `gt()`, `anyOf()` and the like. */
export class Condition<T> {
  declare readonly phantom: T;

  constructor(
    readonly operator: Operator,
    readonly operands: readonly unknown[],
  ) {}
}

/** What a value may be compared with: itself, a condition, or null where it can be null. */
export type Match<V> =
  V | Condition<NonNullable<V>> | (null extends V ? null : never);

interface Compared<Q extends SqlFragment> {
  readonly dialect: QueryDialect<Q>;
  readonly key: string;
  readonly driver: (operand: unknown) => unknown;
}

export function comparison<Q extends SqlFragment>(
  name: Q,
  value: unknown,
  { dialect, key, driver }: Compared<Q>,
): Q {
  const { sql } = dialect;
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
    case 'matching':
      throw new TypeError(
        operator === 'matching'
          ? `matching() is for json columns, not ${key}.`
          : `${operator}() is for array columns, not ${key}.`,
      );
    case 'like':
      return sql`${name} like ${first}`;
    case 'containing':
      return sql`lower(${name}) like lower(${first}) escape '\\'`;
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

export function isListOperator(operator: Operator): operator is ListOperator {
  return operator === 'contains' || operator === 'overlaps';
}
