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
import { checkSchema } from '@tessellation/orm/dialect';

import { type SqliteSettings, sqliteShape } from './config.js';
import { SqliteDatabase } from './database.js';
import { examineFile } from './doctor.js';

/** A SQLite database: inject it to query, and configure it under `name`. */
export class DatabaseDefinition extends InjectionToken<SqliteDatabase> {
  /** The database's config section. */
  readonly config: ConfigSection<
    SqliteSettings,
    settings.SettingsInput<typeof sqliteShape>
  >;

  constructor(readonly name: string) {
    super(`Database(${name})`, {
      hint: `List provideDatabase() for "${name}" in providers.`,
    });
    this.config = defineConfig(name, sqliteShape, {
      registeredBy: `provideDatabase() for "${name}"`,
    });
  }
}

/**
 * Defines another SQLite database, configured under the `name` section.
 * `Database` is the one under `sqlite`.
 *
 * ```ts
 * export const Cache = defineDatabase('cache');
 * provideDatabase(Cache, { path: 'data/cache.db' });
 * await inject(Cache).many(sql`select * from entries`);
 * ```
 */
export function defineDatabase(name: string): DatabaseDefinition {
  return new DatabaseDefinition(name);
}

/** The application's main SQLite database, configured under `sqlite`. */
export const Database = defineDatabase('sqlite');

/** The main database's type: a `SqliteDatabase`. */
export type Database = SqliteDatabase;

export interface DatabaseOptions extends ConfigValues<
  DatabaseDefinition['config']
> {
  /** Table definitions to compare with the database on start, per `checkSchema`. */
  tables?: readonly AnyTable[];
}

/**
 * Opens a SQLite database for the lifetime of the application, applying
 * migrations on start, comparing the result with `tables`, and adding a
 * readiness check named after it. Settings other than `tables` are defaults
 * that its config section overrides. Without a definition, provides
 * `Database`.
 *
 * ```ts
 * provideDatabase({ path: 'data/app.db', migrations: 'migrations' });
 * provideDatabase(Cache, { path: ':memory:' });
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
        new SqliteDatabase(database.name, inject(database.config)),
    }),
    onStart(async () => {
      const db = inject(database);
      db.open();
      if (inject(database.config).migrations !== undefined) {
        await db.migrate();
      }
      await checkSchema(db, tables, {
        mode: db.schemaCheck,
        log: inject(Logger).child(database.name),
        program: 'tessellation-sqlite',
      });
    }),
    provideDoctorCheck({
      name: `the database ${database.name}`,
      connects: true,
      run: async () =>
        examineFile(database.name, inject(database.config), tables),
    }),
    readinessCheck(database.name, async () => inject(database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}
