import { settings } from '@tessellation/core';
import { parsedUrl } from '@tessellation/core/integration';
import type oracledb from 'oracledb';

export const oracleShape = {
  /** Connection URL, such as `oracle://user:pass@host:1521/service`. */
  url: settings.secret(/^oracle:\/\/\S+$/, 'an oracle:// URL'),
  /** Where the database is, when not given in `url`: `host:port/service`, a connect descriptor, or a name in `tnsnames.ora`. */
  connectString: settings.string(/\S/, 'a connect string'),
  /** User name, when not given in `url`. */
  user: settings.string(/\S/, 'a user name'),
  /** Password, when not given in `url`; read it from a file with `${file:...}`. */
  password: settings.secret(),
  /** The schema that names without one are in, when it is not the user's own. */
  schema: settings.string(/^[a-z][a-z0-9_$#]*$/, 'a schema name in lower case'),
  /** Directory of `tnsnames.ora`. */
  configDirectory: settings.string(/\S/, 'a directory'),
  /** Directory of the wallet, `ewallet.pem`, for mutual TLS as with Autonomous Database. */
  walletDirectory: settings.string(/\S/, 'a directory'),
  /** Password of the wallet. */
  walletPassword: settings.secret(),
  /** Pool size. */
  max: settings.integer(1, 1000).default(10),
  /** Close idle connections after this long. */
  idleTimeout: settings.duration().default('30s'),
  /** Give up connecting after this long. */
  connectionTimeout: settings.duration().default('5s'),
  /** Connection attempts on start, with backoff. */
  connectAttempts: settings.integer(1, 100).default(5),
  /** Cancel statements running longer than this. Migrations are not limited. */
  statementTimeout: settings.duration(),
  /** Log queries slower than this at warn level. */
  slowQuery: settings.duration().default('1s'),
  /** How many statements each connection keeps ready to run again. */
  preparedStatements: settings.integer(0, 10_000).default(100),
  /** Default for `transaction()`'s `retries`. */
  transactionRetries: settings.integer(0, 10).default(0),
  /** Directory of migrations, applied in name order on start. */
  migrations: settings.string(/\S/, 'a directory'),
  /** How long to wait for another instance's migrations. */
  migrationLockTimeout: settings.duration().default('5m'),
  /** What to do on start when the database differs from `tables`: `warn`, `fail` or `off`. */
  checkSchema: settings.oneOf(['off', 'warn', 'fail']).default('warn'),
};

/** Settings of an Oracle database, under its config section. */
export type OracleSettings = settings.Settings<typeof oracleShape>;

export type LoginSettings = Pick<
  OracleSettings,
  | 'url'
  | 'connectString'
  | 'user'
  | 'password'
  | 'configDirectory'
  | 'walletDirectory'
  | 'walletPassword'
>;

export function loginOf(url: string): oracledb.ConnectionAttributes {
  const { username, password, host, pathname, search } = parsedUrl(
    url,
    'The url of an Oracle database',
  );
  if (host === '' || pathname.length < 2) {
    throw new TypeError(
      'An oracle:// URL needs a host and a service name: oracle://user:password@host:1521/service.',
    );
  }
  return {
    connectString: `${host}${pathname}${search}`,
    ...(username === '' ? {} : { user: decodeURIComponent(username) }),
    ...(password === '' ? {} : { password: decodeURIComponent(password) }),
  };
}

export function connectionAttributes(
  s: LoginSettings,
): oracledb.ConnectionAttributes {
  return {
    ...(s.url === undefined ? {} : loginOf(s.url.reveal())),
    ...(s.connectString === undefined
      ? {}
      : { connectString: s.connectString }),
    ...(s.user === undefined ? {} : { user: s.user }),
    ...(s.password === undefined ? {} : { password: s.password.reveal() }),
    ...(s.configDirectory === undefined
      ? {}
      : { configDir: s.configDirectory }),
    ...(s.walletDirectory === undefined
      ? {}
      : { walletLocation: s.walletDirectory }),
    ...(s.walletPassword === undefined
      ? {}
      : { walletPassword: s.walletPassword.reveal() }),
  };
}
