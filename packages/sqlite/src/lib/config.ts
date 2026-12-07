import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** The database file, created if missing, or `:memory:`. */
  path: settings.string(/\S/, 'a file path or :memory:'),
  /** Open the file read-only. */
  readOnly: settings.boolean(),
  /** How long to wait for a lock held by another connection. Defaults to 5s. */
  busyTimeout: settings.duration(),
  /** Defaults to `wal`, so reads do not wait for writes. */
  journalMode: settings.oneOf([
    'wal',
    'delete',
    'truncate',
    'persist',
    'memory',
    'off',
  ]),
  /** Defaults to `normal`, which is safe with `wal`. */
  synchronous: settings.oneOf(['off', 'normal', 'full', 'extra']),
  /** Log queries slower than this at warn level. Defaults to 1s. */
  slowQuery: settings.duration(),
  /** Prepared statements kept for reuse. Defaults to 100. */
  statementCache: settings.integer(0, 10_000),
  /** Directory of `.sql` migration files, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /** What to do on start when the database differs from `tables`: `warn` (the default), `fail` or `off`. */
  checkSchema: settings.oneOf(['off', 'warn', 'fail']),
};

/** Settings under the `sqlite` config section. */
export type SqliteSettings = settings.Settings<typeof shape>;

/** The `sqlite` config section. Overrides the options passed in code. */
export const SqliteConfig = defineConfig('sqlite', settings.schema(shape));
