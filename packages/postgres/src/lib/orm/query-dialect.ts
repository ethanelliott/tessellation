import type { SqlQuery } from '@tessellation/orm';
import type { ColumnConfig, QueryDialect } from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (column.kind === 'json') {
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

function fromDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (
    column.kind === 'bigint' &&
    (typeof value === 'string' || typeof value === 'number')
  ) {
    return BigInt(value);
  }
  if (column.kind === 'date' && value instanceof Date) {
    return localDate(value);
  }
  return value;
}

function localDate(value: Date): string {
  const year = String(value.getFullYear()).padStart(4, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const postgresQueries: QueryDialect<SqlQuery> = {
  name: 'postgres',
  sql,
  noLimit: 'all',
  toDriver,
  fromDriver,
};
