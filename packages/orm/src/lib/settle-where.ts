import { Condition } from './comparison.js';
import { isAbsent } from './optional.js';
import { type AnyTable, metaOf } from './table.js';

export type Conditions = Readonly<Record<string, unknown>>;

type Settle = (value: unknown, key: string) => unknown;

/** `undefined` when `optional()` left out every condition there was. */
export function settleWhere(
  where: Conditions,
  table: AnyTable,
  path: readonly string[] = [],
): Conditions | undefined {
  return settleEntries(where, path, (value, key) =>
    settleClause(value, { key, table, path }),
  );
}

export function settleValues(values: Conditions): Conditions {
  return settleEntries(values, [], (value) => value) ?? {};
}

function settleEntries(
  conditions: Conditions,
  path: readonly string[],
  settle: Settle,
): Conditions | undefined {
  const given = Object.entries(conditions).map(([key, value]) => {
    checkDefined(value, [...path, key]);
    return [key, isAbsent(value) ? undefined : settle(value, key)] as const;
  });
  const kept = given.filter(([, value]) => value !== undefined);
  return kept.length === 0 && given.length > 0
    ? undefined
    : Object.fromEntries(kept);
}

function checkDefined(value: unknown, path: readonly string[]): void {
  const missing =
    value === undefined ||
    (value instanceof Condition && value.operands.includes(undefined));
  if (missing) {
    throw new TypeError(
      `where.${path.join('.')} is undefined, which would match more rows than you asked for. Use optional() if it may be missing.`,
    );
  }
}

interface Clause {
  readonly key: string;
  readonly table: AnyTable;
  readonly path: readonly string[];
}

function settleClause(value: unknown, { key, table, path }: Clause): unknown {
  if (key === 'and' || key === 'or') {
    return settleList(value, { key, table, path });
  }
  if (key === 'not') {
    return asWhere(value, (where) => settleWhere(where, table, [...path, key]));
  }
  if (isRelation(key, table)) {
    return asWhere(value, (where) =>
      settleRelated(where, { key, table, path: [...path, key] }),
    );
  }
  return value instanceof Condition && value.operator === 'matching'
    ? settlePattern(value, [...path, key])
    : value;
}

function settleList(value: unknown, { key, table, path }: Clause): unknown {
  const list = asList(value, key);
  const settled = list
    .map((item) => asWhere(item, (where) => settleWhere(where, table, path)))
    .filter((item) => item !== undefined);
  return settled.length === 0 && list.length > 0 ? undefined : settled;
}

const QUANTIFIERS: ReadonlySet<string> = new Set(['some', 'none', 'every']);

function settleRelated(
  value: Conditions,
  { key, table, path }: Clause,
): Conditions | undefined {
  const { kind, target } = metaOf(table).relations[key];
  return kind === 'one'
    ? settleWhere(value, target, path)
    : settleEntries(value, path, (where, quantifier) =>
        QUANTIFIERS.has(quantifier)
          ? asWhere(where, (conditions) =>
              settleWhere(conditions, target, [...path, quantifier]),
            )
          : where,
      );
}

function settlePattern(
  { operands: [pattern] }: Condition<unknown>,
  path: readonly string[],
): unknown {
  if (pattern instanceof Condition) {
    return settlePattern(pattern, path);
  }
  const settled = isPlainObject(pattern) ? settleJson(pattern, path) : pattern;
  return settled === undefined
    ? undefined
    : new Condition('matching', [settled]);
}

function settleJson(
  pattern: Conditions,
  path: readonly string[],
): Conditions | undefined {
  return settleEntries(pattern, path, (value, key) => {
    if (value instanceof Condition) {
      return value.operator === 'matching'
        ? settlePattern(value, [...path, key])
        : value;
    }
    return isPlainObject(value) ? settleJson(value, [...path, key]) : value;
  });
}

export function isRelation(key: string, table: AnyTable): boolean {
  return !hasColumn(table, key) && Object.hasOwn(metaOf(table).relations, key);
}

export function hasColumn(table: AnyTable, key: string): boolean {
  return Object.hasOwn(metaOf(table).columns, key);
}

export function asList(value: unknown, joiner: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`where.${joiner} takes a list of conditions.`);
  }
  return value;
}

export function asWhere<R>(value: unknown, use: (where: Conditions) => R): R {
  if (!isPlainObject(value)) {
    throw new TypeError('A where is an object of conditions.');
  }
  return use(value);
}

function isPlainObject(value: unknown): value is Conditions {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
