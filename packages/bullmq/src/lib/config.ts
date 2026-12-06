import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Connection URL, such as `redis://user:pass@host:6379/0`. */
  url: settings.string(/^rediss?:\/\/\S*$/, 'a redis:// or rediss:// URL'),
  host: settings.string(/\S/, 'a host name'),
  port: settings.integer(1, 65_535),
  username: settings.string(/\S/, 'a user name'),
  password: settings.string(),
  /** Database number. Defaults to 0. */
  db: settings.integer(0, 1000),
  /** Use TLS. */
  tls: settings.boolean(),
  /** Prefix of every key BullMQ writes. Defaults to `bull`. */
  prefix: settings.string(/^\S+$/, 'a key prefix without spaces'),
  /** Wrap queue names in a hashtag (`{emails}`), for Dragonfly and Redis Cluster. */
  hashtags: settings.boolean(),
  /** Run workers in this instance. Defaults to true. */
  workers: settings.boolean(),
  /** Connection attempts on start, with backoff. Defaults to 5. */
  connectAttempts: settings.integer(1, 100),
  /** Timeout of a connection attempt or readiness ping. Defaults to 5s. */
  connectTimeout: settings.duration(),
};

/** Settings under the `bullmq` config section. */
export type BullMQSettings = settings.Settings<typeof shape>;

/** The `bullmq` config section. Overrides the options passed in code. */
export const BullMQConfig = defineConfig('bullmq', settings.schema(shape));
