import { existsSync } from 'node:fs';

import type { AnyTable } from '@tessellation/orm';
import {
  type DatabaseFinding,
  examineDatabase,
  migrationFindings,
  readMigrations,
} from '@tessellation/orm/dialect';

import type { SqliteSettings } from './config.js';
import { SqliteDatabase } from './database.js';

export async function examineFile(
  name: string,
  settings: SqliteSettings,
  tables: readonly AnyTable[],
): Promise<DatabaseFinding[]> {
  const { path, migrations } = settings;
  if (path === undefined) {
    return [
      {
        level: 'problem',
        message: `The database ${name} has no file (${name}.path).`,
      },
    ];
  }
  if (path === ':memory:') {
    return [
      {
        level: 'advice',
        message: `The database ${name} is in memory, so everything in it is lost when the application stops (${name}.path).`,
      },
    ];
  }
  if (!existsSync(path)) {
    return newFile(name, migrations);
  }
  await using database = new SqliteDatabase(name, {
    ...settings,
    readOnly: true,
  });
  return await examineDatabase(database, {
    tables,
    migrates: migrations !== undefined,
    program: 'tessellation-sqlite',
  });
}

async function newFile(
  name: string,
  migrations: string | undefined,
): Promise<DatabaseFinding[]> {
  const files =
    migrations === undefined ? [] : await readMigrations(migrations);
  return migrationFindings(
    name,
    files.map((file) => ({ name: file.name, state: 'pending' })),
  );
}
