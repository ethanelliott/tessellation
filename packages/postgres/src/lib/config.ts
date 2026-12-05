import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Connection URL, such as `postgres://user:pass@host:5432/db`. Usually `${env:DATABASE_URL}`. */
  url: settings.string(/^postgres(ql)?:\/\/\S+$/, 'a postgres:// URL'),
  host: settings.string(/\S/, 'a host name'),
  port: settings.integer(1, 65_535),
  database: settings.string(/\S/, 'a database name'),
  user: settings.string(/\S/, 'a user name'),
  /** Usually `${file:/var/run/secrets/db/password}`. */
  password: settings.string(),
  /** Require TLS. */
  ssl: settings.boolean(),
  /** Pool size. Defaults to 10. */
  max: settings.integer(1, 1000),
  /** Close idle connections after this long. Defaults to 30s. */
  idleTimeout: settings.duration(),
  /** Give up connecting after this long. Defaults to 5s. */
  connectionTimeout: settings.duration(),
  /**
   * Connection attempts on start, with backoff, for databases that are still
   * starting (common on Kubernetes). Defaults to 5.
   */
  connectAttempts: settings.integer(1, 100),
  /** Cancel statements running longer than this (statement_timeout). */
  statementTimeout: settings.duration(),
  /** Log queries slower than this at warn level. Defaults to 1s. */
  slowQuery: settings.duration(),
  /**
   * Default for `transaction()`'s `retries`: how many times a transaction
   * failing with a serialization failure or deadlock runs again. Defaults
   * to 0.
   */
  transactionRetries: settings.integer(0, 10),
  /** Directory of `.sql` migration files, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /**
   * How long to wait for another instance that is migrating before failing
   * startup. Defaults to 5m.
   */
  migrationLockTimeout: settings.duration(),
};

/** Settings under the `postgres` config section. */
export type PostgresSettings = settings.Settings<typeof shape>;

/**
 * The `postgres` config section, registered by `provideDatabase()`. It
 * overrides the options passed in code.
 *
 * ```yaml
 * postgres:
 *   url: ${env:DATABASE_URL}
 *   max: 20
 *   statementTimeout: 30s
 *   migrations: migrations
 * ```
 */
export const PostgresConfig = defineConfig('postgres', settings.schema(shape));
