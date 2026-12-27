import {
  comparison,
  Condition,
  isListOperator,
  type Match,
} from './comparison.js';
import type { JsonType, QueryDialect, SqlFragment } from './dialect.js';
import { checkGiven } from './given.js';

type JsonMatch<V> = V extends readonly unknown[]
  ? Condition<V>
  : V extends object
    ? JsonPattern<V>
    : Match<V>;

/** Values within a JSON column to look for: those keys that `matching()` names, at any depth. */
export type JsonPattern<T> = {
  [K in keyof T]?:
    | JsonMatch<NonNullable<T[K]>>
    | (undefined extends T[K] ? null : never)
    | (null extends T[K] ? null : never);
};

/**
 * A JSON column in which the keys named here have these values, or pass these
 * conditions, whatever else it holds. `null` matches a missing key too, and
 * lists take `contains()` and `overlaps()`.
 *
 * ```ts
 * where: {
 *   settings: matching({ theme: 'dark', editor: { fontSize: gte(14) } }),
 * }
 * ```
 */
export const matching = <T>(pattern: NoInfer<JsonPattern<T>>): Condition<T> =>
  new Condition('matching', [pattern]);

export function namesValues(condition: Condition<unknown>): boolean {
  return (
    condition.operator !== 'matching' ||
    entriesOf(condition.operands[0]).some(([, value]) => value !== undefined)
  );
}

function entriesOf(pattern: unknown): [string, unknown][] {
  if (pattern instanceof Condition) {
    return pattern.operator === 'matching'
      ? entriesOf(pattern.operands[0])
      : [];
  }
  return Object.entries(pattern ?? {}).flatMap(
    ([key, value]: [string, unknown]) =>
      isPattern(value) ? entriesOf(value) : [[key, value]],
  );
}

function isPattern(value: unknown): boolean {
  return value instanceof Condition
    ? value.operator === 'matching'
    : typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Place<Q extends SqlFragment> {
  readonly dialect: QueryDialect<Q>;
  readonly column: Q;
  readonly path: readonly string[];
}

export function matchColumn<Q extends SqlFragment>(
  column: Q,
  condition: Condition<unknown>,
  {
    dialect,
    key,
    driver,
  }: {
    readonly dialect: QueryDialect<Q>;
    readonly key: string;
    readonly driver: (operand: unknown) => unknown;
  },
): Q {
  const { operator } = condition;
  if (operator === 'matching') {
    checkGiven(entriesOf(condition));
  }
  return operator === 'matching' || isListOperator(operator)
    ? matchValue(condition, { dialect, column, path: [] })
    : comparison(column, condition, { dialect, key, driver });
}

function matchJson<Q extends SqlFragment>(
  pattern: unknown,
  place: Place<Q>,
): Q {
  const { sql } = place.dialect;
  if (typeof pattern !== 'object' || pattern === null) {
    throw new TypeError('matching() takes an object of values to look for.');
  }
  const parts = Object.entries(pattern)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) =>
      matchValue(value, { ...place, path: [...place.path, key] }),
    );
  return parts.length === 0
    ? sql`1 = 1`
    : sql`(${sql.join(parts, sql` and `)})`;
}

function matchValue<Q extends SqlFragment>(value: unknown, place: Place<Q>): Q {
  const { dialect, column, path } = place;
  const key = path.join('.');
  if (Array.isArray(value)) {
    throw new TypeError(`Compare the list ${key} with contains([...]).`);
  }
  if (!(value instanceof Condition)) {
    return typeof value === 'object' && value !== null
      ? matchJson(value, place)
      : matchValue(new Condition('=', [value]), place);
  }
  const { operator, operands } = value;
  if (operator === 'matching') {
    return matchJson(operands[0], place);
  }
  if (isListOperator(operator)) {
    return dialect.compareJsonLists(
      operator,
      { column, path },
      asValues(operands[0]),
    );
  }
  const compared = dialect.jsonValue({ column, path }, typeOf(operands, key));
  return comparison(compared, value, {
    dialect,
    key,
    driver: (operand) => operand,
  });
}

function asValues(values: unknown): readonly unknown[] {
  return Array.isArray(values) ? values : [values];
}

function typeOf(operands: readonly unknown[], key: string): JsonType {
  const types = new Set(
    operands.filter((operand) => operand !== null).map((item) => typeof item),
  );
  const [type = 'any'] = types;
  if (
    types.size > 1 ||
    !['any', 'string', 'number', 'boolean'].includes(type)
  ) {
    throw new TypeError(
      `Compare ${key} with strings, with numbers or with booleans.`,
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- checked to be one of them above.
  return type as JsonType;
}
