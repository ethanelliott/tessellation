import type { Logger } from '@tessellation/core';
import type { SqlQuery } from '@tessellation/orm';
import type { BatchOptions } from '@tessellation/orm/dialect';
import type oracledb from 'oracledb';

import { bindOf } from './binds.js';
import { cleanUp, inTurn } from './interruption.js';
import { fetchTypeOf, namedRows } from './results.js';

export interface BatchConnection {
  readonly connection: oracledb.Connection;
  readonly log: Logger;
  readonly inside: <T>(fn: () => Promise<T>) => Promise<T>;
}

export async function* rowBatches<R>(
  { connection, log, inside }: BatchConnection,
  { text, values }: SqlQuery,
  { size, read }: BatchOptions<R>,
): AsyncGenerator<R[], void, undefined> {
  const { resultSet } = await inTurn(connection, () =>
    connection.execute(text, values.map(bindOf), {
      resultSet: true,
      fetchArraySize: size,
      prefetchRows: size,
      fetchTypeHandler: fetchTypeOf,
    }),
  );
  if (resultSet === undefined) {
    throw new TypeError('Only a select has rows to stream.');
  }
  try {
    let full = true;
    while (full) {
      const rows = await inTurn(connection, () => resultSet.getRows(size));
      full = rows.length === size;
      yield await inside(async () => read(namedRows(resultSet.metaData, rows)));
    }
  } finally {
    await cleanUp(() => inTurn(connection, () => resultSet.close()), log);
  }
}
