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

export const quiet: MigrationLog = {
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

export async function schemaAt(path: string): Promise<DatabaseSchema> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return await introspect(connectionExecutor(db));
  } finally {
    db.close();
  }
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
