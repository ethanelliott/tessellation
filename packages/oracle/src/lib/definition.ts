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
import type { AnyTable } from '@tessellation/orm';
import { checkSchema, examineDatabase } from '@tessellation/orm/dialect';

import { type OracleSettings, oracleShape } from './config.js';
import { OracleDatabase } from './database.js';

/** An Oracle database: inject it to query, and configure it under `name`. */
export class DatabaseDefinition extends InjectionToken<OracleDatabase> {
  /** The database's config section. */
  readonly config: ConfigSection<
    OracleSettings,
    settings.SettingsInput<typeof oracleShape>
  >;

  constructor(readonly name: string) {
    super(`Database(${name})`, {
      hint: `List provideDatabase() for "${name}" in providers.`,
    });
    this.config = defineConfig(name, oracleShape, {
      registeredBy: `provideDatabase() for "${name}"`,
    });
  }
}

/**
 * Defines another Oracle database, configured under the `name` section.
 * `Database` is the one under `oracle`.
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

/** The application's main Oracle database, configured under `oracle`. */
export const Database = defineDatabase('oracle');

/** The main database's type: an `OracleDatabase`. */
export type Database = OracleDatabase;

export interface DatabaseOptions extends ConfigValues<
  DatabaseDefinition['config']
> {
  /** Table definitions to compare with the database on start, per `checkSchema`. */
  tables?: readonly AnyTable[];
}

/**
 * Connects to an Oracle database for the lifetime of the application,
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
  return [
    provideConfig(database.config, values),
    provide(database, {
      useFactory: () =>
        new OracleDatabase(database.name, inject(database.config)),
    }),
    onStart(async () => {
      const db = inject(database);
      const log = inject(Logger).child(database.name);
      await db.connect(log);
      if (inject(database.config).migrations !== undefined) {
        await db.migrate();
      }
      await checkSchema(db, tables, {
        mode: db.schemaCheck,
        log,
        program: 'tessellation-oracle',
      });
    }),
    provideDoctorCheck({
      name: `the database ${database.name}`,
      connects: true,
      run: async () => {
        const db = inject(database);
        const { migrations } = inject(database.config);
        await db.ping();
        return examineDatabase(db, {
          tables,
          migrates: migrations !== undefined,
          program: 'tessellation-oracle',
        });
      },
    }),
    readinessCheck(database.name, () => inject(database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}
