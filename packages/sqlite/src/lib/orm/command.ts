import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { type ConfigOptions, defineConfig } from '@tessellation/core';
import { readConfigSection } from '@tessellation/core/integration';
import type { CommandOptions } from '@tessellation/orm/dialect';

import { type SqliteSettings, sqliteShape } from '../config.js';
import { sqliteMigrator } from '../migrations.js';
import { sqliteSchema } from './schema-dialect.js';
import { migratedSchema, quiet, schemaAt } from './scratch.js';

export function sqliteCommand(config: ConfigOptions = {}): CommandOptions {
  const settings = (section: string): SqliteSettings =>
    readConfigSection(defineConfig(section, sqliteShape), config);
  const pathOf = (section: string, database: string | undefined): string => {
    const path = database ?? settings(section).path;
    if (path === undefined) {
      throw new Error(
        `No database file: set ${section}.path in the config files, or pass --database.`,
      );
    }
    return path;
  };
  return {
    program: 'tessellation-sqlite',
    dialect: sqliteSchema,
    section: 'sqlite',
    configuredMigrations: (section) => settings(section).migrations,
    current: migratedSchema,
    introspect: schemaAt,
    withMigrator: async (section, database, use) => {
      const path = pathOf(section, database);
      mkdirSync(dirname(path), { recursive: true });
      const db = new DatabaseSync(path, {
        enableForeignKeyConstraints: true,
      });
      try {
        return await use(sqliteMigrator(db, quiet));
      } finally {
        db.close();
      }
    },
  };
}
