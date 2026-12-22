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
  password: settings.secret(),
  /** Database number. */
  db: settings.integer(0, 1000),
  /** Use TLS. */
  tls: settings.boolean().default(false),
  /** Prefix of every key BullMQ writes. */
  prefix: settings
    .string(/^\S+$/, 'a key prefix without spaces')
    .default('bull'),
  /** Wrap queue names in a hashtag (`{emails}`), for Dragonfly and Redis Cluster. */
  hashtags: settings.boolean().default(false),
  /**
   * Queue of the jobs `provideJob()` schedules. Defaults to
   * `scheduled-jobs-<application.name>`, so applications that share a Redis
   * and a prefix run only their own. Set it where processes of one
   * application have different names.
   */
  jobsQueue: settings.string(
    /^[^\s:{}]+$/,
    'a queue name without spaces, colons or braces',
  ),
  /** Run workers in this instance. */
  workers: settings.boolean().default(true),
  /** Connection attempts on start, with backoff. */
  connectAttempts: settings.integer(1, 100).default(5),
  /** Timeout of a connection attempt or readiness ping. */
  connectTimeout: settings.duration().default('5s'),
};

/** Settings under the `bullmq` config section. */
export type BullMQSettings = settings.Settings<typeof shape>;

/** The `bullmq` config section. Overrides the settings passed to `provideBullMQ()`. */
export const BullMQConfig = defineConfig('bullmq', shape, {
  registeredBy: 'provideBullMQ()',
});
