import type { SqlQuery } from '@tessellation/orm';
import oracledb from 'oracledb';

/** What a value is read or written as. */
export type ValueKind =
  | 'boolean'
  | 'bytes'
  | 'date'
  | 'digits'
  | 'json'
  | 'longText'
  | 'number'
  | 'real'
  | 'text'
  | 'timestamp'
  | 'vector';

const TYPES: Record<ValueKind, oracledb.DbType> = {
  boolean: oracledb.DB_TYPE_BOOLEAN,
  bytes: oracledb.DB_TYPE_BLOB,
  date: oracledb.DB_TYPE_VARCHAR,
  digits: oracledb.DB_TYPE_VARCHAR,
  json: oracledb.DB_TYPE_JSON,
  longText: oracledb.DB_TYPE_CLOB,
  number: oracledb.DB_TYPE_NUMBER,
  real: oracledb.DB_TYPE_BINARY_DOUBLE,
  text: oracledb.DB_TYPE_VARCHAR,
  timestamp: oracledb.DB_TYPE_TIMESTAMP_LTZ,
  vector: oracledb.DB_TYPE_VECTOR,
};

const LONGEST_TEXT = 32_767;
const LONGEST_IN_ROW = 4000;

export class Value {
  constructor(
    readonly kind: ValueKind,
    readonly value: unknown,
  ) {}
}

export class Returned {
  constructor(
    readonly name: string,
    readonly kind: ValueKind | 'rows',
  ) {}
}

interface Bind {
  readonly dir: number;
  readonly type: oracledb.DbType;
  readonly val?: unknown;
  readonly maxSize?: number;
}

export function bindOf(value: unknown): Bind {
  if (value instanceof Returned) {
    return returnedBind(value);
  }
  const { kind, value: given } =
    value instanceof Value ? value : new Value(kindOf(value), value);
  return {
    dir: oracledb.BIND_IN,
    type: typeFor(kind, given),
    val: nativeValue(kind, given),
  };
}

function typeFor(kind: ValueKind, value: unknown): oracledb.DbType {
  return kind === 'longText' && isShort(value)
    ? oracledb.DB_TYPE_VARCHAR
    : TYPES[kind];
}

function isShort(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && Buffer.byteLength(value) <= LONGEST_IN_ROW)
  );
}

function returnedBind({ kind }: Returned): Bind {
  const type = kind === 'rows' ? oracledb.DB_TYPE_CURSOR : TYPES[kind];
  return {
    dir: oracledb.BIND_OUT,
    type,
    ...(type === oracledb.DB_TYPE_VARCHAR ? { maxSize: LONGEST_TEXT } : {}),
  };
}

function kindOf(value: unknown): ValueKind {
  switch (typeof value) {
    case 'number':
      return 'number';
    case 'bigint':
      return 'digits';
    case 'boolean':
      return 'boolean';
    case 'string':
      return Buffer.byteLength(value) > LONGEST_TEXT ? 'longText' : 'text';
    case 'object':
      return kindOfObject(value);
    case 'undefined':
      return 'text';
    default:
      throw new TypeError(`A query cannot take a ${typeof value} as a value.`);
  }
}

function kindOfObject(value: object | null): ValueKind {
  if (value === null) {
    return 'text';
  }
  if (value instanceof Date) {
    return 'timestamp';
  }
  if (value instanceof Uint8Array) {
    return 'bytes';
  }
  return value instanceof Float32Array || value instanceof Float64Array
    ? 'vector'
    : 'json';
}

function nativeValue(kind: ValueKind, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (kind) {
    case 'digits':
      return typeof value === 'number' || typeof value === 'bigint'
        ? value.toString()
        : value;
    case 'bytes':
      return value instanceof Uint8Array ? asBuffer(value) : value;
    case 'json':
      return JSON.parse(JSON.stringify(value));
    default:
      return value;
  }
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function manyBinds(queries: readonly SqlQuery[]): {
  rows: unknown[][];
  bindDefs: oracledb.BindDefinition[];
} {
  const binds = queries.map(({ values }) => values.map(bindOf));
  const bindDefs = (binds[0] ?? []).map((_, index) =>
    definitionOf(binds.map((row) => row[index])),
  );
  return {
    bindDefs,
    rows: binds.map((row) =>
      row.filter(({ dir }) => dir === oracledb.BIND_IN).map(({ val }) => val),
    ),
  };
}

function definitionOf(column: readonly Bind[]): oracledb.BindDefinition {
  const { dir, type, maxSize } =
    column.find((bind) => bind.type === oracledb.DB_TYPE_CLOB) ?? column[0];
  return {
    dir,
    type,
    ...(type === oracledb.DB_TYPE_VARCHAR
      ? { maxSize: maxSize ?? longest(column.map(({ val }) => val)) }
      : {}),
  };
}

function longest(values: readonly unknown[]): number {
  return values.reduce<number>(
    (most, value) =>
      typeof value === 'string'
        ? Math.max(most, Buffer.byteLength(value))
        : most,
    1,
  );
}

export function returnedIn({ values }: Pick<SqlQuery, 'values'>): Returned[] {
  return values.filter((value) => value instanceof Returned);
}
