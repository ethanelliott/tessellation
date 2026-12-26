import { type AnyTable, metaOf } from './table.js';

function namesRows(
  where: Readonly<Record<string, unknown>>,
  table: AnyTable,
): boolean {
  const named = (item: unknown, of = table): boolean =>
    namesRows(asWhere(item), of);
  return Object.entries(where).some(([key, value]) => {
    if (value === undefined) {
      return false;
    }
    if (key === 'and') {
      return asList(value, key).some((item) => named(item));
    }
    if (key === 'or') {
      return asList(value, key).every((item) => named(item));
    }
    if (isRelation(key, table)) {
      const { kind, target } = metaOf(table).relations[key];
      return kind === 'one'
        ? named(value, target)
        : Object.entries(asWhere(value)).some(
            ([quantifier, related]) =>
              related !== undefined &&
              (quantifier !== 'every' || named(related, target)),
          );
    }
    return true;
  });
}

export function checkNamesRows(
  where: Readonly<Record<string, unknown>>,
  table: AnyTable,
  { action, otherwise }: { action: string; otherwise: string },
): void {
  if (!namesRows(where, table)) {
    throw new TypeError(
      `${action}() needs a where that names the rows; ${otherwise}.`,
    );
  }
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

export function asWhere(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('A where is an object of conditions.');
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- checked to be a plain object above.
  return value as Readonly<Record<string, unknown>>;
}
