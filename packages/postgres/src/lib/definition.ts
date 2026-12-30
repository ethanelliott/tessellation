import {
  type ConfigSection,
  type ConfigValues,
  defineConfig,
  inject,
  InjectionToken,
  Logger,
  onStart,
  provide,
  provideConfig,
  provideDoctorCheck,
  type Provider,
  readinessCheck,
  type settings,
} from '@tessellation/core';
import { provideMigratedDatabase } from '@tessellation/core/integration';
import type { AnyTable, Migrations } from '@tessellation/orm';
import {
  checkSchema,
  examineDatabase,
  examineMigrationList,
  warnOfUnlisted,
  withoutMigrations,
} from '@tessellation/orm/dialect';

import { type PostgresSettings, postgresShape } from './config.js';
import { PostgresDatabase } from './database.js';

/** A PostgreSQL database: inject it to query, and configure it under `name`. */
export class DatabaseDefinition extends InjectionToken<PostgresDatabase> {
  /** The database's config section. */
  readonly config: ConfigSection<
    PostgresSettings,
    settings.SettingsInput<typeof postgresShape>
  >;

  constructor(readonly name: string) {
    super(`Database(${name})`, {
      hint: `List provideDatabase() for "${name}" in providers.`,
    });
    this.config = defineConfig(name, postgresShape, {
      registeredBy: `provideDatabase() for "${name}"`,
    });
  }
}

/**
 * Defines another PostgreSQL database, configured under the `name` section.
 * `Database` is the one under `postgres`.
 *
 * ```ts
 * export const Reporting = defineDatabase('reporting');
 * provideDatabase(Reporting, { migrations: 'migrations/reporting' });
 * await inject(Reporting).many(sql`select * from daily_totals`);
 * ```
 */
export function defineDatabase(name: string): DatabaseDefinition {
  return new DatabaseDefinition(name);
}

/** The application's main PostgreSQL database, configured under `postgres`. */
export const Database = defineDatabase('postgres');

/** The main database's type: a `PostgresDatabase`. */
export type Database = PostgresDatabase;

export interface DatabaseOptions extends Omit<
  ConfigValues<DatabaseDefinition['config']>,
  'migrations'
> {
  /**
   * Directory of migrations, applied in name order on start. Give the
   * migrations themselves for a program that is bundled or compiled; then the
   * directory in the config section is only for the command.
   */
  migrations?: string | Migrations;
  /** Table definitions to compare with the database on start, per `checkSchema`. */
  tables?: readonly AnyTable[];
}

/**
 * Connects to a PostgreSQL database for the lifetime of the application,
 * applying migrations on start, comparing the result with `tables`, and adding
 * a readiness check named after it. Settings other than `tables` are defaults
 * that its config section overrides. Without a definition, provides `Database`.
 *
 * ```ts
 * provideDatabase({ migrations: 'migrations' });
 * provideDatabase(Reporting, { max: 2 });
 * ```
 */
export function provideDatabase(options?: DatabaseOptions): Provider[];
export function provideDatabase(
  database: DatabaseDefinition,
  options?: DatabaseOptions,
): Provider[];
export function provideDatabase(
  first: DatabaseDefinition | DatabaseOptions = {},
  second: DatabaseOptions = {},
): Provider[] {
  const database = first instanceof DatabaseDefinition ? first : Database;
  const options = first instanceof DatabaseDefinition ? second : first;
  const { tables = [], ...values } = options;
  const { migrations, settings } = withoutMigrations(values);
  return [
    provideConfig(database.config, settings),
    provide(database, {
      useFactory: () =>
        new PostgresDatabase(
          database.name,
          inject(database.config),
          migrations,
        ),
    }),
    onStart(async ({ signal }) => {
      await open(database, tables, signal);
    }),
    provideMigratedDatabase(database.name, () => inject(database)),
    provideDoctorCheck({
      name: `the database ${database.name}`,
      connects: true,
      run: async () => {
        const db = inject(database);
        await db.ping();
        return examineDatabase(db, {
          tables,
          program: 'tessellation-postgres',
        });
      },
    }),
    ...checkMigrationList(database, migrations),
    readinessCheck(database.name, () => inject(database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}

async function open(
  database: DatabaseDefinition,
  tables: NonNullable<DatabaseOptions['tables']>,
  signal: AbortSignal,
): Promise<void> {
  const db = inject(database);
  const log = inject(Logger).child(database.name);
  await db.connect(log, signal);
  if (db.hasMigrations) {
    await db.migrate({ signal });
  }
  await checkSchema(db, tables, {
    mode: db.schemaCheck,
    log,
    program: 'tessellation-postgres',
  });
}

function checkMigrationList(
  { name, config }: DatabaseDefinition,
  migrations: Migrations | undefined,
): Provider[] {
  return [
    onStart(async () => {
      const log = inject(Logger).child(name);
      await warnOfUnlisted(migrations, inject(config).migrations, log);
    }),
    provideDoctorCheck({
      name: `the migrations of ${name}`,
      run: async () =>
        examineMigrationList(name, migrations, inject(config).migrations),
    }),
  ];
}
