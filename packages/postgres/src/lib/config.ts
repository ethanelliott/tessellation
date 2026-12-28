import { settings } from '@tessellation/core';
import type pg from 'pg';

import { valueTypes } from './zoneless-times.js';

export const postgresShape = {
  /** Connection URL, such as `postgres://user:pass@host:5432/db`. */
  url: settings.secret(/^postgres(ql)?:\/\/\S+$/, 'a postgres:// URL'),
  /** URLs of read replicas, for `onReplica()`. Settings such as `password`, `ssl` and `max` apply to each. */
  replicas: settings
    .list(settings.secret(/^postgres(ql)?:\/\/\S+$/, 'a postgres:// URL'))
    .default([]),
  /** Server host, when not given in `url`. */
  host: settings.string(/\S/, 'a host name'),
  /** Server port, when not given in `url`. */
  port: settings.integer(1, 65_535),
  /** Database name, when not given in `url`. */
  database: settings.string(/\S/, 'a database name'),
  /** User name, when not given in `url`. */
  user: settings.string(/\S/, 'a user name'),
  /** Password, when not given in `url`; read it from a file with `${file:...}`. */
  password: settings.secret(),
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
  /** Cancel statements running longer than this (statement_timeout). Migrations are not limited. */
  statementTimeout: settings.duration(),
  /** Log queries slower than this at warn level. */
  slowQuery: settings.duration().default('1s'),
  /** How many different queries each connection keeps prepared, so that PostgreSQL can reuse their plans. Queries run once, or past this many, are not. Behind PgBouncer in transaction mode this needs its `max_prepared_statements`. */
  preparedStatements: settings.integer(0, 10_000).default(0),
  /** Default for `transaction()`'s `retries`. */
  transactionRetries: settings.integer(0, 10).default(0),
  /** Directory of migrations, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /** How long to wait for another instance's migrations. */
  migrationLockTimeout: settings.duration().default('5m'),
  /** What to do on start when the database differs from `tables`: `warn`, `fail` or `off`. */
  checkSchema: settings.oneOf(['off', 'warn', 'fail']).default('warn'),
};

/** Settings of a PostgreSQL database, under its config section. */
export type PostgresSettings = settings.Settings<typeof postgresShape>;

export function poolOptions(s: PostgresSettings, url = s.url): pg.PoolConfig {
  return {
    ...(url === undefined ? {} : { connectionString: url.reveal() }),
    ...(s.host === undefined ? {} : { host: s.host }),
    ...(s.port === undefined ? {} : { port: s.port }),
    ...(s.database === undefined ? {} : { database: s.database }),
    ...(s.user === undefined ? {} : { user: s.user }),
    ...(s.password === undefined ? {} : { password: s.password.reveal() }),
    ...(s.ssl === true ? { ssl: true } : {}),
    ...(s.statementTimeout === undefined
      ? {}
      : { statement_timeout: s.statementTimeout }),
    types: valueTypes,
    max: s.max,
    idleTimeoutMillis: s.idleTimeout,
    connectionTimeoutMillis: s.connectionTimeout,
  };
}
