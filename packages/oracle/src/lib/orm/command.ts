import { type ConfigOptions, defineConfig } from '@tessellation/core';
import { readConfigSection } from '@tessellation/core/integration';
import type { CommandOptions } from '@tessellation/orm/dialect';

import {
  connectionAttributes,
  loginOf,
  type OracleSettings,
  oracleShape,
} from '../config.js';
import { oracleMigrator } from '../migrations.js';
import { oracleSchema } from './schema-dialect.js';
import { connector, migratedSchema, quiet, schemaAt } from './scratch.js';

export function oracleCommand(config: ConfigOptions = {}): CommandOptions {
  const settings = (section: string): OracleSettings =>
    readConfigSection(defineConfig(section, oracleShape), config);
  return {
    program: 'tessellation-oracle',
    dialect: oracleSchema,
    section: 'oracle',
    configuredMigrations: (section) => settings(section).migrations,
    current: (directory, url) =>
      migratedSchema(
        directory,
        url ?? (config.env ?? process.env)['ORACLE_SCRATCH_URL'],
      ),
    introspect: schemaAt,
    withMigrator: async (section, database, use) => {
      const configured = database === undefined ? settings(section) : undefined;
      const attributes =
        configured === undefined
          ? loginOf(database ?? '')
          : connectionAttributes(configured);
      return use(
        oracleMigrator({
          connect: connector(attributes, configured?.schema),
          log: quiet,
          lockTimeout: configured?.migrationLockTimeout ?? 60_000,
        }),
      );
    },
  };
}
