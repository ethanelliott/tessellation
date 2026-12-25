import type { SqlQuery } from '@tessellation/orm';
import oracledb from 'oracledb';

import { type Returned, returnedIn } from './binds.js';
import { nameOf } from './names.js';

export interface QueryResult<Row> {
  readonly rows: Row[];
  /** Rows inserted, updated, deleted or returned. */
  readonly rowCount: number;
}

export type AnyRow = Record<string, unknown>;

type FetchType = ReturnType<
  NonNullable<oracledb.ExecuteOptions['fetchTypeHandler']>
>;

const MOST_EXACT_DIGITS = 15;

export function fetchTypeOf({
  dbType,
  precision = 0,
}: Pick<oracledb.Metadata<unknown>, 'dbType' | 'precision'>): FetchType {
  switch (dbType) {
    case oracledb.DB_TYPE_CLOB:
    case oracledb.DB_TYPE_NCLOB:
      return { type: oracledb.STRING };
    case oracledb.DB_TYPE_BLOB:
      return { type: oracledb.BUFFER };
    case oracledb.DB_TYPE_NUMBER:
      return precision > MOST_EXACT_DIGITS
        ? { type: oracledb.STRING, converter: withLeadingZero }
        : undefined;
    default:
      return undefined;
  }
}

function withLeadingZero(digits: unknown): unknown {
  return typeof digits === 'string'
    ? digits.replace(/^(-?)\./, '$10.')
    : digits;
}

export function namedRows(
  metaData: readonly { readonly name: string }[] | undefined,
  rows: readonly unknown[],
): AnyRow[] {
  const names = (metaData ?? []).map(({ name }) => nameOf(name));
  return rows.map((values) => {
    const row: AnyRow = {};
    if (Array.isArray(values)) {
      for (const [index, name] of names.entries()) {
        row[name] = values[index];
      }
    }
    return row;
  });
}

export async function resultOf(
  query: SqlQuery,
  result: oracledb.Result<unknown>,
): Promise<QueryResult<AnyRow>> {
  const returned = returnedIn(query);
  const rows =
    returned.length === 0
      ? namedRows(result.metaData, result.rows ?? [])
      : await returnedRows(returned, result.outBinds);
  return { rows, rowCount: result.rowsAffected ?? rows.length };
}

export async function returnedRows(
  returned: readonly Returned[],
  outBinds: unknown,
): Promise<AnyRow[]> {
  const columns = Array.isArray(outBinds) ? outBinds.map(listOf) : [];
  const count = columns[0]?.length ?? 0;
  const rows: AnyRow[] = Array.from({ length: count }, () => ({}));
  for (const [index, { name, kind }] of returned.entries()) {
    for (const [position, row] of rows.entries()) {
      const value = await readValue(columns[index]?.[position]);
      row[name] = kind === 'digits' ? withLeadingZero(value) : value;
    }
  }
  return rows;
}

function listOf(values: unknown): readonly unknown[] {
  return Array.isArray(values) ? values : [values];
}

async function readValue(value: unknown): Promise<unknown> {
  if (isCursor(value)) {
    try {
      return namedRows(value.metaData, await value.getRows(0));
    } finally {
      await value.close();
    }
  }
  return isLob(value) ? value.getData() : value;
}

function isCursor(value: unknown): value is oracledb.ResultSet<unknown> {
  return hasMethod(value, 'getRows');
}

function isLob(value: unknown): value is oracledb.Lob {
  return hasMethod(value, 'getData');
}

function hasMethod(value: unknown, name: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, name) === 'function'
  );
}
