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
    default:
      return undefined;
  }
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
  return column.kind === 'timestamp'
    ? sql`to_char(${name} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
    : undefined;
}

export const postgresQueries: QueryDialect<SqlQuery> = {
  name: 'postgres',
  sql,
  noLimit: 'all',
  maxParameters: 65_535,
  toDriver,
  fromDriver,
  decoder,
  preciseColumn,
};
