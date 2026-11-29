import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /**
   * Connection URL, such as `redis://user:pass@host:6379/0` or `rediss://...`
   * for TLS. Usually `${env:REDIS_URL}`.
   */
  url: settings.string(/^rediss?:\/\/\S*$/, 'a redis:// or rediss:// URL'),
  host: settings.string(/\S/, 'a host name'),
  port: settings.integer(1, 65_535),
  username: settings.string(/\S/, 'a user name'),
  /** Usually `${file:/var/run/secrets/redis/password}`. */
  password: settings.string(),
  /** Database number. Defaults to 0. */
  db: settings.integer(0, 1000),
  /** Use TLS. */
  tls: settings.boolean(),
  /** Prefix of every key BullMQ writes. Defaults to `bull`. */
  prefix: settings.string(/^\S+$/, 'a key prefix without spaces'),
  /**
   * Wrap queue names in a hashtag (`{emails}`), so each queue's keys share a
   * slot. Required on Dragonfly (run with `--cluster_mode=emulated
   * --lock_on_hashtags`) and on Redis Cluster. Changing it moves every queue
   * to new keys.
   */
  hashtags: settings.boolean(),
  /**
   * Run workers in this instance. Defaults to true; set it to false on
   * replicas that should only add jobs.
   */
  workers: settings.boolean(),
  /**
   * Connection attempts on start, with backoff, for a server that is still
   * starting. Defaults to 5.
   */
  connectAttempts: settings.integer(1, 100),
  /** Give up on a connection attempt or a readiness ping after this long. Defaults to 5s. */
  connectTimeout: settings.duration(),
};

/** Settings under the `bullmq` config section. */
export type BullMQSettings = settings.Settings<typeof shape>;

/**
 * The `bullmq` config section, registered by `provideBullMQ()`. It overrides
 * the options passed in code.
 *
 * ```yaml
 * bullmq:
 *   url: ${env:REDIS_URL}
 *   hashtags: true # on Dragonfly
 *   workers: ${env:RUN_WORKERS:-true}
 * ```
 */
export const BullMQConfig = defineConfig('bullmq', settings.schema(shape));
