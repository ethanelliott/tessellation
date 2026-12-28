import {
  type ConfigValues,
  inject,
  Logger,
  onStart,
  provideConfig,
  type Provider,
  readinessCheck,
} from '@tessellation/core';
import {
  dependsOn,
  parsedUrl,
  provideCacheBackend,
  provideLockBackend,
} from '@tessellation/core/integration';
import { Redis, type RedisOptions } from 'ioredis';

import { RedisCacheBackend } from './cache-backend.js';
import { RedisConfig, type RedisSettings } from './config.js';
import { RedisLockBackend } from './lock-backend.js';

function redisOptions(s: RedisSettings): RedisOptions {
  return {
    ...(s.host === undefined ? {} : { host: s.host }),
    ...(s.port === undefined ? {} : { port: s.port }),
    ...(s.username === undefined ? {} : { username: s.username }),
    ...(s.password === undefined ? {} : { password: s.password.reveal() }),
    ...(s.db === undefined ? {} : { db: s.db }),
    ...(s.tls ? { tls: {} } : {}),
    connectTimeout: s.connectTimeout,
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  };
}

/** The application's Redis connection. Commands fail while disconnected instead of waiting. */
export class RedisClient implements AsyncDisposable {
  /** The ioredis connection. */
  readonly redis: Redis;
  private readonly settings = inject(RedisConfig);
  private readonly log = inject(Logger).child('redis');
  private lastError: string | undefined;

  constructor() {
    const { url } = this.settings;
    const options = redisOptions(this.settings);
    this.redis =
      url === undefined
        ? new Redis(options)
        : new Redis(parsedUrl(url, 'redis.url').href, options);
    this.redis.on('error', (error: Error) => {
      if (error.message !== this.lastError) {
        this.lastError = error.message;
        this.log.warn('Connection error', { err: error });
      }
    });
    this.redis.on('ready', () => {
      if (this.lastError !== undefined) {
        this.lastError = undefined;
        this.log.info('Reconnected');
      }
    });
  }

  /** `name` under the configured key prefix: `<prefix>:<name>`. */
  key(name: string): string {
    return `${this.settings.prefix}:${name}`;
  }

  async connect(): Promise<void> {
    const attempts = this.settings.connectAttempts;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.ping();
        this.log.info('Connected', { attempt });
        return;
      } catch (error) {
        if (attempt >= attempts) {
          throw new Error('Could not connect to Redis.', { cause: error });
        }
        const delay = Math.min(200 * 2 ** (attempt - 1), 3000);
        this.log.warn('Could not connect; retrying', {
          attempt,
          delayMs: delay,
          err: error,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  /** Whether Redis answers a PING within the connect timeout. */
  async ping(): Promise<boolean> {
    await this.ready();
    await withTimeout(this.redis.ping(), 'PING timed out.', this.timeout);
    return true;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    try {
      await this.redis.quit();
    } catch (error) {
      this.log.warn('Redis did not quit cleanly; disconnecting', {
        err: error,
      });
      this.redis.disconnect();
    }
  }

  private get timeout(): number {
    return this.settings.connectTimeout;
  }

  private async ready(): Promise<void> {
    const { redis } = this;
    if (redis.status === 'ready') {
      return;
    }
    if (redis.status === 'wait' || redis.status === 'end') {
      // eslint-disable-next-line tessellation/require-error-cause -- the 'error' listener logs connection failures.
      redis.connect().catch(() => undefined);
    }
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const onReady = (): void => {
      resolve(undefined);
    };
    redis.once('ready', onReady);
    try {
      await withTimeout(
        promise,
        `Not connected (${redis.status}).`,
        this.timeout,
      );
    } finally {
      redis.off('ready', onReady);
    }
  }
}

dependsOn(RedisClient, RedisConfig);

function withTimeout<T>(
  promise: Promise<T>,
  message: string,
  ms: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Connects to Redis for the lifetime of the application, with a
 * `redis-client` readiness check, and adds the `redis` backends for
 * `cache.backend` and `locks.backend`. `settings` are defaults that the `redis` config
 * section overrides.
 *
 * ```ts
 * providers: [provideRedis()];
 * ```
 */
export function provideRedis(
  settings?: ConfigValues<typeof RedisConfig>,
): Provider[] {
  return [
    provideConfig(RedisConfig, settings),
    RedisClient,
    onStart(async () => {
      await inject(RedisClient).connect();
    }),
    readinessCheck('redis-client', () => inject(RedisClient).ping(), {
      timeout: 2000,
    }),
    provideCacheBackend(
      'redis',
      () => new RedisCacheBackend(inject(RedisClient)),
    ),
    provideLockBackend(
      'redis',
      () => new RedisLockBackend(inject(RedisClient)),
    ),
  ];
}
