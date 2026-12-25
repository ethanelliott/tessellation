import type { SqlQuery } from '@tessellation/orm';
import type {
  JsonPlace,
  JsonType,
  ListOperator,
} from '@tessellation/orm/dialect';

import { quoteText } from '../names.js';
import { sql } from '../sql.js';

const TYPED: Record<Exclude<JsonType, 'any'>, readonly [string, string]> = {
  string: ['stringOnly', 'varchar2(4000)'],
  number: ['numberOnly', 'number'],
  boolean: ['booleanOnly', 'boolean'],
};

function pathOf(keys: readonly string[], suffix = ''): SqlQuery {
  const steps = keys.map((key) => `.${JSON.stringify(key)}`).join('');
  return sql.unsafe(quoteText(`$${steps}${suffix}`));
}

export function jsonValue(
  { column, path }: JsonPlace<SqlQuery>,
  type: JsonType,
): SqlQuery {
  if (type === 'any') {
    return sql`case when json_exists(${column}, ${pathOf(path, '?(@.type() != "null")')}) then 1 end`;
  }
  const [method, returned] = TYPED[type];
  return sql`json_value(${column}, ${pathOf(path, `.${method}()`)} returning ${sql.unsafe(returned)})`;
}

export function compareJsonLists(
  operator: ListOperator,
  { column, path }: JsonPlace<SqlQuery>,
  values: readonly unknown[],
): SqlQuery {
  const holds = values.map((value) => {
    const method = typedMethod(value);
    return sql`json_exists(${column}, ${pathOf(path, `[*]?(@.${method}() == $v)`)} passing ${value} as "v")`;
  });
  const isList = sql`json_value(${column}, ${pathOf(path, '.type()')}) = 'array'`;
  if (holds.length === 0) {
    return operator === 'contains' ? isList : sql`1 = 0`;
  }
  const joiner = operator === 'contains' ? ' and ' : ' or ';
  return sql`(${isList} and (${sql.join(holds, sql.unsafe(joiner))}))`;
}

function typedMethod(value: unknown): string {
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return TYPED[type][0];
  }
  throw new TypeError(
    'Oracle looks in a list within JSON for text, numbers and booleans alone.',
  );
}

export function compareLists(
  operator: ListOperator,
  column: SqlQuery,
  list: unknown,
): SqlQuery {
  const items = (source: SqlQuery, name: string): SqlQuery =>
    sql`json_table(${source}, '$[*]' columns (item varchar2(4000) path '$')) ${sql.unsafe(name)}`;
  const held = sql`select 1 from ${items(column, 'held')} where decode(held.item, wanted.item, 1) = 1`;
  const wanted = items(sql`${list}`, 'wanted');
  return operator === 'contains'
    ? sql`(${column} is not null and not exists (select 1 from ${wanted} where not exists (${held})))`
    : sql`exists (select 1 from ${wanted} where exists (${held}))`;
}
