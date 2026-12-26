import type { SqlQuery } from '@tessellation/orm';
import {
  type ColumnConfig,
  decimalSize,
  decimalUnits,
  type QueryDialect,
  type RowSlice,
  vectorSize,
  vectorValue,
  wordSearch,
} from '@tessellation/orm/dialect';

import { Value } from '../binds.js';
import { sql } from '../sql.js';
import { compareJsonLists, compareLists, jsonValue } from './json.js';
import { valueKind } from './kinds.js';
import { oracleWrites } from './writes.js';

function toDriver(column: ColumnConfig, value: unknown): unknown {
  const kind = valueKind(column);
  if (kind === 'json') {
    const text =
      value === null
        ? null
        : JSON.stringify(value, (_key, item: unknown) =>
            typeof item === 'bigint' ? item.toString() : item,
          );
    return sql`json(${new Value('longText', text)})`;
  }
  if (value === null) {
    return new Value(kind, null);
  }
  if (column.kind === 'decimal') {
    decimalUnits(column, value);
  }
  return new Value(
    kind,
    column.kind === 'vector'
      ? Float32Array.from(vectorValue(column, value))
      : value,
  );
}

function decoder(
  column: ColumnConfig,
): ((value: unknown) => unknown) | undefined {
  switch (column.kind) {
    case 'id':
    case 'integer':
    case 'real':
      return (value) => (typeof value === 'string' ? Number(value) : value);
    case 'bigint':
      return (value) =>
        typeof value === 'string' || typeof value === 'number'
          ? BigInt(value)
          : value;
    case 'decimal':
      return (value) =>
        typeof value === 'string' || typeof value === 'number'
          ? withScale(String(value), decimalSize(column).scale)
          : value;
    case 'date':
      return (value) => (value instanceof Date ? localDate(value) : value);
    case 'vector':
      return (value) =>
        value instanceof Float32Array ? Array.from(value) : value;
    case 'array':
      return column.element?.kind === 'bigint' ? bigints : undefined;
    default:
      return undefined;
  }
}

function bigints(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map((item) => BigInt(String(item)))
    : value;
}

function withScale(digits: string, scale: number): string {
  const [whole, fraction = ''] = digits.split('.');
  return scale === 0 ? whole : `${whole}.${fraction.padEnd(scale, '0')}`;
}

function localDate(value: Date): string {
  const year = String(value.getFullYear()).padStart(4, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function fromDriver(column: ColumnConfig, value: unknown): unknown {
  const decode = value === null ? undefined : decoder(column);
  return decode === undefined ? value : decode(value);
}

function slice(
  query: SqlQuery,
  { limit, offset = 0, nearest = false }: RowSlice,
): SqlQuery {
  const from = offset === 0 ? query : sql`${query} offset ${offset} rows`;
  return limit === undefined
    ? from
    : sql`${from} fetch ${sql.unsafe(nearest ? 'approx ' : '')}first ${limit} rows only`;
}

function exactNumber(column: ColumnConfig, expression: SqlQuery): SqlQuery {
  switch (column.kind) {
    case 'bigint':
      return sql`cast(${expression} as number(38))`;
    case 'decimal': {
      const { scale } = decimalSize(column);
      return sql`cast(${expression} as number(38, ${sql.unsafe(String(scale))}))`;
    }
    default:
      return expression;
  }
}

function difference(
  column: ColumnConfig,
  name: SqlQuery,
  value: unknown,
): SqlQuery | undefined {
  switch (valueKind(column)) {
    case 'vector':
      return sql`vector_distance(${name}, ${value}, manhattan)`;
    case 'longText':
    case 'bytes':
      return sql`dbms_lob.compare(${name}, ${value})`;
    default:
      return undefined;
  }
}

export const oracleQueries: QueryDialect<SqlQuery> = {
  name: 'oracle',
  sql,
  now: 'systimestamp',
  noLimit: '',
  slice,
  writes: oracleWrites,
  exactNumber,
  maxParameters: 65_535,
  toDriver,
  fromDriver,
  difference,
  compareLists,
  jsonValue,
  compareJsonLists,
  search: (columns, { text }) => wordSearch(sql, columns, text),
  distance: (column, name, to) =>
    sql`vector_distance(${name}, ${to}, ${sql.unsafe(vectorSize(column).distance)})`,
  decoder,
};
