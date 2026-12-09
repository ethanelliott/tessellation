import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Connection URL, such as `redis://user:pass@host:6379/0`. */
  url: settings.string(/^rediss?:\/\/\S*$/, 'a redis:// or rediss:// URL'),
  /** Server host, when not given in `url`. */
  host: settings.string(/\S/, 'a host name'),
  /** Server port, when not given in `url`. */
  port: settings.integer(1, 65_535),
  /** User name, when not given in `url`. */
  username: settings.string(/\S/, 'a user name'),
  /** Password, when not given in `url`; read it from a file with `${file:...}`. */
  password: settings.string(),
  /** Database number. */
  db: settings.integer(0, 1000),
  /** Use TLS. */
  tls: settings.boolean().default(false),
  /** Prefix of every key written. */
  prefix: settings
    .string(/^\S+$/, 'a key prefix without spaces')
    .default('tessellation'),
  /** Connection attempts on start, with backoff. */
  connectAttempts: settings.integer(1, 100).default(5),
  /** Timeout of a connection attempt or readiness ping. */
  connectTimeout: settings.duration().default('5s'),
};

/** Settings under the `redis` config section. */
export type RedisSettings = settings.Settings<typeof shape>;

/** The `redis` config section. Overrides the settings passed to `provideRedis()`. */
export const RedisConfig = defineConfig('redis', shape, {
  registeredBy: 'provideRedis()',
});
