import type { SqlQuery } from '@tessellation/orm';
import type { BatchOptions } from '@tessellation/orm/dialect';
import type oracledb from 'oracledb';

import { bindOf } from './binds.js';
import { fetchTypeOf, namedRows } from './results.js';

export interface BatchConnection {
  readonly connection: oracledb.Connection;
  readonly inside: <T>(fn: () => Promise<T>) => Promise<T>;
}

export async function* rowBatches<R>(
  { connection, inside }: BatchConnection,
  { text, values }: SqlQuery,
  { size, read }: BatchOptions<R>,
): AsyncGenerator<R[], void, undefined> {
  const { resultSet } = await connection.execute(text, values.map(bindOf), {
    resultSet: true,
    fetchArraySize: size,
    prefetchRows: size,
    fetchTypeHandler: fetchTypeOf,
  });
  if (resultSet === undefined) {
    throw new TypeError('Only a select has rows to stream.');
  }
  try {
    let full = true;
    while (full) {
      const rows = await resultSet.getRows(size);
      full = rows.length === size;
      yield await inside(async () => read(namedRows(resultSet.metaData, rows)));
    }
  } finally {
    await resultSet.close();
  }
}
