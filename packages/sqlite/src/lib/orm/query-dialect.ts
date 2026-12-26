import type { SqlQuery } from '@tessellation/orm';
import {
  type ColumnConfig,
  decimalSize,
  decimalText,
  decimalUnits,
  type ListOperator,
  type QueryDialect,
  vectorValue,
  wordSearch,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { listJson, NOW } from './columns.js';
import { compareJsonLists, jsonValue } from './json.js';
import { distance, vectorBytes, vectorOf } from './vectors.js';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  switch (column.kind) {
    case 'json':
      return JSON.stringify(value);
    case 'array':
      return Array.isArray(value) ? listJson(value) : value;
    case 'vector':
      return vectorBytes(vectorValue(column, value));
    case 'decimal':
      return decimalUnits(column, value);
    default:
      return value;
  }
}

function decoder(
  column: ColumnConfig,
): ((value: unknown) => unknown) | undefined {
  switch (column.kind) {
    case 'boolean':
      return (value) => value === 1 || value === 1n;
    case 'bigint':
      return (value) => (typeof value === 'number' ? BigInt(value) : value);
    case 'timestamp':
      return (value) => (typeof value === 'string' ? new Date(value) : value);
    case 'json':
      return (value): unknown =>
        typeof value === 'string' ? JSON.parse(value) : value;
    case 'array':
      return (value) =>
        typeof value === 'string' ? listOf(column, value) : value;
    case 'vector':
      return (value) =>
        value instanceof Uint8Array ? [...vectorOf(value)] : value;
    case 'decimal':
      return (value) =>
        typeof value === 'number' || typeof value === 'bigint'
          ? decimalText(column, BigInt(value))
          : value;
    default:
      return undefined;
  }
}

function fromDriver(column: ColumnConfig, value: unknown): unknown {
  const decode = value === null ? undefined : decoder(column);
  return decode === undefined ? value : decode(value);
}

function listOf(column: ColumnConfig, json: string): unknown {
  const list: unknown = JSON.parse(json);
  return column.element?.kind === 'bigint' && Array.isArray(list)
    ? list.map((item) => BigInt(String(item)))
    : list;
}

function compareLists(
  operator: ListOperator,
  column: SqlQuery,
  list: unknown,
): SqlQuery {
  const wanted = sql`select wanted.value from json_each(${list}) as wanted`;
  const held = sql`select held.value from (select ${column} as items) as own, json_each(own.items) as held`;
  return operator === 'contains'
    ? sql`(${column} is not null and not exists (${wanted} except ${held}))`
    : sql`exists (${wanted} intersect ${held})`;
}

export const sqliteQueries: QueryDialect<SqlQuery> = {
  name: 'sqlite',
  sql,
  now: NOW,
  noLimit: '-1',
  limit: (rows) => sql`+${rows}`,
  maxParameters: 32_766,
  rowLocks: false,
  toDriver,
  fromDriver,
  compareLists,
  jsonValue,
  compareJsonLists,
  search: (columns, { text }) => wordSearch(sql, columns, text),
  distance,
  averageUnits: (column) =>
    column.kind === 'decimal' ? 10 ** decimalSize(column).scale : 1,
  decoder,
};
