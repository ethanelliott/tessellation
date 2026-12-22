import type { SqlQuery } from '@tessellation/orm';
import type { ColumnConfig, QueryDialect } from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  if (value === null) {
    return null;
  }
  return column.kind === 'json' ? JSON.stringify(value) : value;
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
    default:
      return value;
  }
}

export const sqliteQueries: QueryDialect<SqlQuery> = {
  name: 'sqlite',
  sql,
  noLimit: '-1',
  maxParameters: 32_766,
  rowLocks: false,
  toDriver,
  fromDriver,
};
