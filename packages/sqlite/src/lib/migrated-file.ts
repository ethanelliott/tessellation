import { existsSync } from 'node:fs';

import type { Migrations, MigrationStatus } from '@tessellation/orm';
import { readMigrations } from '@tessellation/orm/dialect';

import type { SqliteSettings } from './config.js';
import type { SqliteDatabase } from './database.js';

type MigratedFile = Pick<
  SqliteDatabase,
  'hasMigrations' | 'migrationStatus' | 'name' | 'rollback'
>;

export function migratedFile(
  database: SqliteDatabase,
  { path }: SqliteSettings,
  source: string | Migrations | undefined,
): MigratedFile {
  if (path === undefined || path === ':memory:' || existsSync(path)) {
    return database;
  }
  return {
    name: database.name,
    hasMigrations: database.hasMigrations,
    migrationStatus: async () => pending(source),
    rollback: async () => Promise.resolve([]),
  };
}

export async function pending(
  source: string | Migrations | undefined,
): Promise<MigrationStatus[]> {
  const migrations = source === undefined ? [] : await readMigrations(source);
  return migrations.map(({ name }) => ({ name, state: 'pending' }));
}
