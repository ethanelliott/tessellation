import { existsSync } from 'node:fs';

import type { AnyTable, Migrations } from '@tessellation/orm';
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
  given: {
    readonly tables: readonly AnyTable[];
    readonly migrations: Migrations | undefined;
  },
): Promise<DatabaseFinding[]> {
  const { path } = settings;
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
    return newFile(name, given.migrations ?? settings.migrations);
  }
  await using database = new SqliteDatabase(
    name,
    { ...settings, readOnly: true },
    given.migrations,
  );
  return await examineDatabase(database, {
    tables: given.tables,
    program: 'tessellation-sqlite',
  });
}

async function newFile(
  name: string,
  migrations: string | Migrations | undefined,
): Promise<DatabaseFinding[]> {
  const files =
    migrations === undefined ? [] : await readMigrations(migrations);
  return migrationFindings(
    name,
    files.map((file) => ({ name: file.name, state: 'pending' })),
  );
}
