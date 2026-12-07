import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Connection URL, such as `postgres://user:pass@host:5432/db`. */
  url: settings.string(/^postgres(ql)?:\/\/\S+$/, 'a postgres:// URL'),
  host: settings.string(/\S/, 'a host name'),
  port: settings.integer(1, 65_535),
  database: settings.string(/\S/, 'a database name'),
  user: settings.string(/\S/, 'a user name'),
  password: settings.string(),
  /** Require TLS. */
  ssl: settings.boolean(),
  /** Pool size. */
  max: settings.integer(1, 1000).default(10),
  /** Close idle connections after this long. */
  idleTimeout: settings.duration().default('30s'),
  /** Give up connecting after this long. */
  connectionTimeout: settings.duration().default('5s'),
  /** Connection attempts on start, with backoff. */
  connectAttempts: settings.integer(1, 100).default(5),
  /** Cancel statements running longer than this (statement_timeout). */
  statementTimeout: settings.duration(),
  /** Log queries slower than this at warn level. */
  slowQuery: settings.duration().default('1s'),
  /** Default for `transaction()`'s `retries`. */
  transactionRetries: settings.integer(0, 10).default(0),
  /** Directory of `.sql` migration files, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /** How long to wait for another instance's migrations. */
  migrationLockTimeout: settings.duration().default('5m'),
  /** What to do on start when the database differs from `tables`: `warn`, `fail` or `off`. */
  checkSchema: settings.oneOf(['off', 'warn', 'fail']).default('warn'),
};

/** Settings under the `postgres` config section. */
export type PostgresSettings = settings.Settings<typeof shape>;

/** The `postgres` config section. Overrides the settings passed to `provideDatabase()`. */
export const PostgresConfig = defineConfig('postgres', settings.schema(shape));
