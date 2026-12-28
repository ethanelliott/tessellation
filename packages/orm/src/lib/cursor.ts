import { HTTP_PROBLEM, type HttpProblem } from './http-problem.js';
import { type AnyTable, metaOf, tableName } from './table.js';
import { gt, lt } from './where.js';

/** A `page()` cursor that cannot be read, or was made for another order. HTTP answers it with a 400. */
export class CursorError extends Error {
  override readonly name = 'CursorError';
  readonly [HTTP_PROBLEM]: HttpProblem = {
    status: 400,
    code: 'invalid_cursor',
    detail: this.message,
  };
}

type Direction = 'asc' | 'desc';
type Order = readonly (readonly [string, Direction])[];
type Values = Readonly<Record<string, unknown>>;

export function pageOrder(
  table: AnyTable,
  orderBy: Readonly<Record<string, unknown>> | undefined,
): Order {
  const order: [string, Direction][] = [];
  for (const [key, direction] of Object.entries(orderBy ?? {})) {
    if (direction === undefined) {
      continue;
    }
    if (direction !== 'asc' && direction !== 'desc') {
      throw new TypeError(`orderBy.${key} must be asc or desc.`);
    }
    order.push([key, direction]);
  }
  const ordered = new Set(order.map(([key]) => key));
  const { primaryKey } = metaOf(table);
  if (primaryKey.length === 0 && order.length === 0) {
    throw new TypeError(
      `page() needs an orderBy for ${tableName(table)}, which has no primary key.`,
    );
  }
  for (const key of primaryKey) {
    if (!ordered.has(key)) {
      order.push([key, 'asc']);
    }
  }
  return order;
}

const PRECISE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{4,9}Z$/;

export function encodeCursor(
  order: Order,
  row: Values,
  precise: (key: string) => unknown,
): string {
  const values = order.map(([key]) => {
    const value = row[key];
    if (value === null || value === undefined) {
      throw new TypeError(
        `page() cannot continue after a row whose ${key} is null; order by columns that are never null.`,
      );
    }
    const exact = precise(key);
    return typeof exact === 'string' && PRECISE_TIME.test(exact)
      ? { d: exact }
      : tagged(value, key);
  });
  return Buffer.from(
    JSON.stringify({ k: order.map(([key]) => key), v: values }),
  ).toString('base64url');
}

export function afterCursor(order: Order, cursor: string): Values {
  const values = decode(order, cursor);
  const alternatives = order.map(([key, direction], index) => {
    const condition: Record<string, unknown> = {};
    for (const [earlier] of order.slice(0, index)) {
      condition[earlier] = values[earlier];
    }
    const value = values[key];
    condition[key] = direction === 'asc' ? gt(value) : lt(value);
    return condition;
  });
  return { or: alternatives };
}

function decode(order: Order, cursor: string): Values {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch (error) {
    throw new CursorError('The cursor cannot be read.', { cause: error });
  }
  const keys = order.map(([key]) => key);
  if (
    !isCursor(parsed) ||
    parsed.k.length !== keys.length ||
    parsed.k.some((key, index) => key !== keys[index])
  ) {
    throw new CursorError('The cursor was made for another order.');
  }
  const values: Record<string, unknown> = {};
  keys.forEach((key, index) => {
    values[key] = untagged(parsed.v[index]);
  });
  return values;
}

function isCursor(value: unknown): value is { k: unknown[]; v: unknown[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'k' in value &&
    'v' in value &&
    Array.isArray(value.k) &&
    Array.isArray(value.v) &&
    value.k.length === value.v.length
  );
}

function tagged(value: unknown, key: string): unknown {
  if (value instanceof Date) {
    return { d: value.toISOString() };
  }
  if (typeof value === 'bigint') {
    return { n: value.toString() };
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  throw new TypeError(
    `page() cannot order by ${key}: only text, numbers, booleans and dates can be continued from.`,
  );
}

function untagged(value: unknown): unknown {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'object' && value !== null) {
    const time = 'd' in value ? timeOf(value.d) : undefined;
    if (time !== undefined) {
      return time;
    }
    if (
      'n' in value &&
      typeof value.n === 'string' &&
      /^-?\d+$/.test(value.n)
    ) {
      return BigInt(value.n);
    }
  }
  throw new CursorError('The cursor holds a value it cannot use.');
}

function timeOf(text: unknown): Date | string | undefined {
  if (typeof text !== 'string') {
    return undefined;
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  return PRECISE_TIME.test(text) ? text : date;
}
