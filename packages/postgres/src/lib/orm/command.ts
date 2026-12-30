import { type ConfigOptions, defineConfig } from '@tessellation/core';
import { readConfigSection } from '@tessellation/core/integration';
import type { CommandOptions } from '@tessellation/orm/dialect';
import pg from 'pg';

import {
  poolOptions,
  type PostgresSettings,
  postgresShape,
} from '../config.js';
import { postgresMigrator } from '../migrations.js';
import { postgresSchema } from './schema-dialect.js';
import {
  existingDatabase,
  migratedSchema,
  quiet,
  schemaAt,
} from './scratch.js';

export function postgresCommand(config: ConfigOptions = {}): CommandOptions {
  const settings = (section: string): PostgresSettings =>
    readConfigSection(defineConfig(section, postgresShape), config);
  return {
    program: 'tessellation-postgres',
    dialect: postgresSchema,
    section: 'postgres',
    configuredMigrations: (section) => settings(section).migrations,
    current: migratedSchema,
    introspect: schemaAt,
    existing: existingDatabase,
    withMigrator: async (section, database, use) => {
      const configured = database === undefined ? settings(section) : undefined;
      const pool = new pg.Pool({
        ...(configured === undefined
          ? { connectionString: database }
          : poolOptions(configured)),
        max: 1,
      });
      try {
        return await use(
          postgresMigrator({
            pool,
            log: quiet,
            lockTimeout: configured?.migrationLockTimeout ?? 60_000,
          }),
        );
      } finally {
        await pool.end();
      }
    },
  };
}
