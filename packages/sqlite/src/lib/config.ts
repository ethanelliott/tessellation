import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** The database file, created if missing, or `:memory:`. */
  path: settings.string(/\S/, 'a file path or :memory:'),
  /** Open the file read-only. */
  readOnly: settings.boolean().default(false),
  /** How long to wait for a lock held by another connection. */
  busyTimeout: settings.duration().default('5s'),
  /** `wal` lets reads go on while writing. */
  journalMode: settings
    .oneOf(['wal', 'delete', 'truncate', 'persist', 'memory', 'off'])
    .default('wal'),
  /** `normal` is safe with `wal`. */
  synchronous: settings
    .oneOf(['off', 'normal', 'full', 'extra'])
    .default('normal'),
  /** Log queries slower than this at warn level. */
  slowQuery: settings.duration().default('1s'),
  /** Prepared statements kept for reuse. */
  statementCache: settings.integer(0, 10_000).default(100),
  /** Directory of `.sql` migration files, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /** What to do on start when the database differs from `tables`: `warn`, `fail` or `off`. */
  checkSchema: settings.oneOf(['off', 'warn', 'fail']).default('warn'),
};

/** Settings under the `sqlite` config section. */
export type SqliteSettings = settings.Settings<typeof shape>;

/** The `sqlite` config section. Overrides the settings passed to `provideDatabase()`. */
export const SqliteConfig = defineConfig('sqlite', settings.schema(shape));
