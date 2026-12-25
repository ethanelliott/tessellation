import { constraintViolation, type SqlQuery } from '@tessellation/orm';
import type oracledb from 'oracledb';

import { manyBinds, returnedIn } from './binds.js';
import { oracleCode, UNIQUE_BROKEN } from './errors.js';
import { type AnyRow, type QueryResult, returnedRows } from './results.js';

/** Which rows to leave out: those another row has the values of, in these columns or in any unique ones. */
export interface Ignoring {
  readonly conflict: readonly string[] | undefined;
}

export async function writeMany(
  connection: oracledb.Connection,
  queries: readonly SqlQuery[],
  ignoring: Ignoring | undefined,
): Promise<QueryResult<AnyRow>> {
  const [first] = queries;
  const { rows, bindDefs } = manyBinds(queries);
  const result = await connection.executeMany(first.text, rows, {
    bindDefs,
    ...(ignoring === undefined ? {} : { batchErrors: true }),
  });
  for (const error of result.batchErrors ?? []) {
    if (ignoring === undefined || !isIgnored(error, ignoring)) {
      throw error;
    }
  }
  const returned = returnedIn(first);
  const written: AnyRow[][] = [];
  for (const row of result.outBinds ?? []) {
    written.push(await returnedRows(returned, row));
  }
  return { rows: written.flat(), rowCount: result.rowsAffected ?? 0 };
}

function isIgnored(error: unknown, { conflict }: Ignoring): boolean {
  if (oracleCode(error) !== UNIQUE_BROKEN) {
    return false;
  }
  const { columns = [] } = constraintViolation(error) ?? {};
  return (
    conflict === undefined ||
    columns.length === 0 ||
    (columns.length === conflict.length &&
      conflict.every((name) => columns.includes(name)))
  );
}

const ATTEMPTS = 3;

export function isMerge(text: string): boolean {
  return /^\s*merge\b/i.test(text);
}

export async function againAfterConflict<R>(
  merge: () => Promise<R>,
): Promise<R> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await merge();
    } catch (error) {
      if (attempt >= ATTEMPTS || oracleCode(error) !== UNIQUE_BROKEN) {
        throw error;
      }
    }
  }
}
