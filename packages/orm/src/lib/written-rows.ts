import type { Executor, SqlFragment } from './dialect.js';
import { insertBatches, type PlannedRow } from './insert-batches.js';
import type { Statements } from './statements.js';
import { type AnyTable, metaOf, tableName } from './table.js';

interface Batch {
  readonly rows: PlannedRow['values'][];
  readonly update: readonly string[];
}

export interface RowWriter<Q extends SqlFragment> {
  readonly statements: Statements<Q>;
  readonly executor: Executor<Q>;
  readonly statement: (batch: Batch) => Q;
  readonly keys: readonly string[] | undefined;
  readonly ignoring?:
    { readonly conflict: readonly string[] | undefined } | undefined;
}

type RawRow = Record<string, unknown>;

export function returnedKeys(
  select: readonly PropertyKey[] | undefined,
): readonly string[] | undefined {
  if (select?.length === 0) {
    throw new TypeError('select needs at least one column to return.');
  }
  return select && [...new Set(select.map(String))];
}

export function onlyRow<R>(
  rows: readonly R[],
  action: string,
  table: AnyTable,
): R {
  const row = rows.at(0);
  if (row === undefined) {
    throw new Error(`The ${action} into ${tableName(table)} returned no row.`);
  }
  return row;
}

export async function writtenRows<Q extends SqlFragment>(
  planned: readonly PlannedRow[],
  writer: RowWriter<Q>,
): Promise<RawRow[]> {
  const { statements, executor } = writer;
  const batches = insertBatches(
    planned,
    (statements.dialect.maxParameters ?? Number.POSITIVE_INFINITY) -
      metaOf(statements.table).keys.length,
  );
  const run = async (): Promise<RawRow[]> => {
    const written: (readonly RawRow[])[] = [];
    for (const batch of batches) {
      written.push(await writeBatch(batch, writer));
    }
    return written.flat();
  };
  return batches.length > 1 && executor.transaction !== undefined
    ? executor.transaction(run)
    : run();
}

async function writeBatch<Q extends SqlFragment>(
  batch: readonly PlannedRow[],
  { statements, executor, statement, keys, ignoring }: RowWriter<Q>,
): Promise<readonly RawRow[]> {
  const update = batch[0]?.update ?? [];
  const returning = (rows: PlannedRow['values'][]): Q =>
    statements.returning(statement({ rows, update }), keys);
  const { rows } =
    executor.writeRows === undefined
      ? await executor.query(returning(batch.map(({ values }) => values)))
      : await executor.writeRows(
          batch.map(({ values }) => returning([values])),
          ignoring,
        );
  return rows;
}
