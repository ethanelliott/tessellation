import type { SqlQuery } from '@tessellation/orm';
import {
  type ColumnConfig,
  decimalUnits,
  type QueryDialect,
  vectorValue,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { zonelessTime } from '../zoneless-times.js';
import { compareJsonLists, jsonValue } from './json.js';
import { search } from './search.js';
import { distance } from './vectors.js';

const NOW = 'clock_timestamp()';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (column.kind === 'json') {
    return JSON.stringify(value);
  }
  if (column.kind === 'vector') {
    return JSON.stringify(vectorValue(column, value));
  }
  if (column.kind === 'decimal') {
    decimalUnits(column, value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return column.zoneless === true && value instanceof Date
    ? value.toISOString()
    : value;
}

function decoder(
  column: ColumnConfig,
): ((value: unknown) => unknown) | undefined {
  switch (column.kind) {
    case 'bigint':
      return (value) =>
        typeof value === 'string' || typeof value === 'number'
          ? BigInt(value)
          : value;
    case 'date':
      return (value) => (value instanceof Date ? localDate(value) : value);
    case 'timestamp':
      return column.zoneless === true ? zonelessTime : undefined;
    case 'vector':
      return (value): unknown =>
        typeof value === 'string' ? JSON.parse(value) : value;
    case 'array':
      return column.element === undefined
        ? undefined
        : listDecoder(column.element);
    default:
      return undefined;
  }
}

function listDecoder(
  element: ColumnConfig,
): ((value: unknown) => unknown) | undefined {
  const decode = decoder(element);
  return decode === undefined
    ? undefined
    : (value) =>
        Array.isArray(value)
          ? value.map((item) => (item === null ? null : decode(item)))
          : value;
}

function fromDriver(column: ColumnConfig, value: unknown): unknown {
  const decode = value === null ? undefined : decoder(column);
  return decode === undefined ? value : decode(value);
}

function localDate(value: Date): string {
  const year = String(value.getFullYear()).padStart(4, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function preciseColumn(
  column: ColumnConfig,
  name: SqlQuery,
): SqlQuery | undefined {
  if (column.kind !== 'timestamp') {
    return undefined;
  }
  const time =
    column.zoneless === true ? name : sql`${name} at time zone 'UTC'`;
  return sql`to_char(${time}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export const postgresQueries: QueryDialect<SqlQuery> = {
  name: 'postgres',
  sql,
  now: NOW,
  nowFor: ({ zoneless }) =>
    zoneless === true ? `${NOW} at time zone 'UTC'` : undefined,
  noLimit: 'all',
  maxParameters: 65_535,
  toDriver,
  fromDriver,
  compareLists: (operator, column, list) =>
    operator === 'contains'
      ? sql`${column} @> ${list}`
      : sql`${column} && ${list}`,
  jsonValue,
  compareJsonLists,
  search,
  distance,
  decoder,
  preciseColumn,
};
