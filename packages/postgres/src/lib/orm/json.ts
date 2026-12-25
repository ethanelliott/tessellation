import type { SqlQuery } from '@tessellation/orm';
import type {
  JsonPlace,
  JsonType,
  ListOperator,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

const TYPES: Record<Exclude<JsonType, 'any'>, string> = {
  string: 'text',
  number: 'numeric',
  boolean: 'boolean',
};

export function jsonValue(
  { column, path }: JsonPlace<SqlQuery>,
  type: JsonType,
): SqlQuery {
  const text = sql`${column} #>> ${path}::text[]`;
  return type === 'any'
    ? sql`(${text})`
    : sql`case when jsonb_typeof(${column} #> ${path}::text[]) = ${type} then (${text})::${sql.unsafe(TYPES[type])} end`;
}

export function compareJsonLists(
  operator: ListOperator,
  { column, path }: JsonPlace<SqlQuery>,
  values: readonly unknown[],
): SqlQuery {
  const list = sql`case when jsonb_typeof(${column} #> ${path}::text[]) = 'array' then ${column} #> ${path}::text[] end`;
  const wanted = sql`${JSON.stringify(values)}::jsonb`;
  return operator === 'contains'
    ? sql`${list} @> ${wanted}`
    : sql`exists (select from jsonb_array_elements(${list}) as held (value) where ${wanted} @> jsonb_build_array(held.value))`;
}
