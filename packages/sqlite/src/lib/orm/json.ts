import type { SqlQuery } from '@tessellation/orm';
import type {
  JsonPlace,
  JsonType,
  ListOperator,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

const TYPES: Record<Exclude<JsonType, 'any'>, string> = {
  string: "('text')",
  number: "('integer', 'real')",
  boolean: "('true', 'false')",
};

function pathOf(keys: readonly string[]): string {
  const unusable = keys.find((key) => /["\\]/.test(key));
  if (unusable !== undefined) {
    throw new TypeError(
      `SQLite cannot look up a JSON key with quotes or backslashes: ${unusable}`,
    );
  }
  return ['$', ...keys.map((key) => `"${key}"`)].join('.');
}

export function jsonValue(
  { column, path }: JsonPlace<SqlQuery>,
  type: JsonType,
): SqlQuery {
  const value = sql`json_extract(${column}, ${pathOf(path)})`;
  return type === 'any'
    ? value
    : sql`case when json_type(${column}, ${pathOf(path)}) in ${sql.unsafe(TYPES[type])} then ${value} end`;
}

export function compareJsonLists(
  operator: ListOperator,
  { column, path }: JsonPlace<SqlQuery>,
  values: readonly unknown[],
): SqlQuery {
  const wanted = sql`select wanted.value from json_each(${JSON.stringify(values)}) as wanted`;
  const held = sql`select held.value from (select ${column} as list) as own, json_each(own.list, ${pathOf(path)}) as held`;
  const isList = sql`json_type(${column}, ${pathOf(path)}) = 'array'`;
  return operator === 'contains'
    ? sql`(${isList} and not exists (${wanted} except ${held}))`
    : sql`(${isList} and exists (${wanted} intersect ${held}))`;
}
