import { DatabaseSync } from 'node:sqlite';

import type { SqlQuery } from '@tessellation/orm';
import type {
  DatabaseSchema,
  Executor,
  MigrationLog,
} from '@tessellation/orm/dialect';

import { sqliteMigrator } from '../migrations.js';
import { toParameter } from '../parameters.js';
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
    await sqliteMigrator(db, quiet).migrate(directory);
    return await introspect(connectionExecutor(db));
  } finally {
    db.close();
  }
}

/** Undoes the last `steps` migrations applied to the database file at `path`. */
export async function rollbackAt(
  directory: string,
  path: string,
  steps: number,
): Promise<string[]> {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    return await sqliteMigrator(db, quiet).rollback(directory, steps);
  } finally {
    db.close();
  }
}
