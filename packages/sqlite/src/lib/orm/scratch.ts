import { DatabaseSync } from 'node:sqlite';

import type { DatabaseSchema, Executor } from '@tessellation/orm';

import { type MigrationLog, Migrator } from '../migrations.js';
import { toParameter } from '../parameters.js';
import type { SqlQuery } from '../sql.js';
import { introspect } from './introspect.js';

const quiet: MigrationLog = {
  info: () => undefined,
  warn: () => undefined,
};

function connectionExecutor(db: DatabaseSync): Executor<SqlQuery> {
  return {
    query: async (query) => {
      const rows = db.prepare(query.text).all(...query.values.map(toParameter));
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
}

/** The tables the migrations make, applied to an in-memory database. */
export async function migratedSchema(
  directory: string,
): Promise<DatabaseSchema> {
  const db = new DatabaseSync(':memory:', {
    enableForeignKeyConstraints: true,
  });
  try {
    await new Migrator(db, quiet).migrate(directory);
    return await introspect(connectionExecutor(db));
  } finally {
    db.close();
  }
}
