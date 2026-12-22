import type { SqlQuery } from '@tessellation/orm';
import {
  type ColumnConfig,
  decimalSize,
  decimalText,
  decimalUnits,
  type ListOperator,
  type QueryDialect,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { listJson } from './columns.js';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  switch (column.kind) {
    case 'json':
      return JSON.stringify(value);
    case 'array':
      return Array.isArray(value) ? listJson(value) : value;
    case 'decimal':
      return decimalUnits(column, value);
    default:
      return value;
  }
}

function fromDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  switch (column.kind) {
    case 'boolean':
      return value === 1 || value === 1n;
    case 'bigint':
      return typeof value === 'number' ? BigInt(value) : value;
    case 'timestamp':
      return typeof value === 'string' ? new Date(value) : value;
    case 'json':
      return typeof value === 'string' ? JSON.parse(value) : value;
    case 'array':
      return typeof value === 'string' ? listOf(column, value) : value;
    case 'decimal':
      return typeof value === 'number' || typeof value === 'bigint'
        ? decimalText(column, BigInt(value))
        : value;
    default:
      return value;
  }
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
  noLimit: '-1',
  maxParameters: 32_766,
  rowLocks: false,
  toDriver,
  fromDriver,
  compareLists,
  average: (column, value) =>
    column.kind === 'decimal' ? value / 10 ** decimalSize(column).scale : value,
};
