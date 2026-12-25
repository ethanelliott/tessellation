import { type AnyTable, metaOf, tableName } from './table.js';

interface Upsert {
  readonly table: AnyTable;
  readonly executor: {
    readonly transaction?:
      (<R>(fn: () => Promise<R>) => Promise<R>) | undefined;
  };
  readonly count: number;
}

export async function allUpserted<R>(
  upsert: () => Promise<R[]>,
  { table, executor, count }: Upsert,
): Promise<R[]> {
  if (metaOf(table).scoped.length === 0) {
    return upsert();
  }
  const checked = async (): Promise<R[]> => {
    const stored = await upsert();
    if (stored.length < count) {
      throw new Error(
        `The upsert into ${tableName(table)} conflicts with a row outside its scopedTo() column. Put that column in the unique index.`,
      );
    }
    return stored;
  };
  return executor.transaction === undefined
    ? checked()
    : executor.transaction(checked);
}
