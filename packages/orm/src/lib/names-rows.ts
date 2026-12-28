import { Condition } from './comparison.js';
import { namesValues } from './json-where.js';
import {
  asList,
  asWhere,
  type Conditions,
  isRelation,
  settleWhere,
} from './settle-where.js';
import { type AnyTable, columnOf, metaOf, tableName } from './table.js';

function namesRows(where: Conditions, table: AnyTable): boolean {
  const named = (item: unknown, of = table): boolean =>
    asWhere(item, (conditions) => namesRows(conditions, of));
  return Object.entries(where).some(([key, value]) => {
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
        : asWhere(value, (quantifiers) =>
            Object.entries(quantifiers).some(
              ([quantifier, related]) =>
                quantifier !== 'every' || named(related, target),
            ),
          );
    }
    return !(value instanceof Condition) || namesValues(value);
  });
}

export function checkNamesRows(
  where: Conditions,
  table: AnyTable,
  action: string,
): void {
  if (!namesRows(settleWhere(where, table) ?? {}, table)) {
    throw new TypeError(
      `${action}() needs a where that names the rows; to ${action} every row, write the query with sql.`,
    );
  }
}

export function checkAnyRow(
  where: Conditions | undefined,
  table: AnyTable,
  action: string,
): void {
  if (where !== undefined && settleWhere(where, table) === undefined) {
    throw new TypeError(
      `${action}() has no condition left: optional() left out every one of them.`,
    );
  }
}

interface OneRow {
  readonly table: AnyTable;
  readonly withDeleted: boolean;
  readonly action: string;
}

export function checkNamesOneRow(where: Conditions, one: OneRow): void {
  const { table, action } = one;
  const { scoped } = metaOf(table);
  const equal = new Set([
    ...scoped,
    ...Object.entries(settleWhere(where, table) ?? {})
      .filter(([, value]) => isOneValue(value))
      .map(([key]) => key),
  ]);
  if (!uniqueKeys(one).some((keys) => keys.every((key) => equal.has(key)))) {
    throw new TypeError(
      `${action}() is about one row, so its where needs the primary key of ${tableName(table)} or the columns of a unique index. For the first of several rows, use findOne().`,
    );
  }
}

function isOneValue(value: unknown): boolean {
  return value instanceof Condition
    ? value.operator === '=' && value.operands[0] !== null
    : value !== null;
}

function uniqueKeys({ table, withDeleted }: OneRow): readonly string[][] {
  const { primaryKey, keys, indexes, deletedAt } = metaOf(table);
  const live =
    deletedAt === undefined || withDeleted
      ? undefined
      : `"${columnOf(table, deletedAt).binding?.name ?? deletedAt}" is null`;
  return [
    [...primaryKey],
    ...keys
      .filter((key) => columnOf(table, key).config.unique)
      .map((key) => [key]),
    ...indexes
      .filter(
        ({ unique, predicate }) =>
          unique && (predicate === undefined || predicate === live),
      )
      .map(({ columns }) =>
        columns.map(({ column }) => column.binding?.key ?? ''),
      ),
  ].filter((columns) => columns.length > 0);
}
