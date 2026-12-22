import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { Logger } from '../logging/logger.js';
import { CacheConfig, createCacheBackend } from './cache-backend.js';

/** Options for an entry. */
export interface CacheEntryOptions {
  /** How long the entry lives. Defaults to `cache.ttl`. */
  ttl?: Duration;
}

/**
 * Caches JSON values in the backend `cache.backend` names: in memory by
 * default, or shared between instances with `@tessellation/redis`. Values
 * are stored as JSON, so read back as plain data; `undefined` is never
 * cached, so cache a missing value as `null`.
 *
 * ```ts
 * const user = await inject(Cache).getOrSet(`user:${id}`, () => users.find(id), { ttl: '1m' });
 * ```
 */
export class Cache implements AsyncDisposable {
  private readonly backend = createCacheBackend();
  private readonly defaultTtl = inject(CacheConfig).ttl;
  private readonly log = inject(Logger).child('cache');
  private readonly loading = new Map<string, Promise<unknown>>();

  /** The value under `key`, or undefined when there is none or the backend fails. */
  async get<T>(key: string): Promise<T | undefined> {
    try {
      const text = await this.backend.get(key);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the type it stored under this key.
      return text === undefined ? undefined : (JSON.parse(text) as T);
    } catch (error) {
      this.log.warn('Could not read from the cache', { key, err: error });
      return undefined;
    }
  }

  /** Stores `value` under `key`. Logs and carries on when the backend fails. */
  async set(
    key: string,
    value: unknown,
    options: CacheEntryOptions = {},
  ): Promise<void> {
    if (value === undefined) {
      return;
    }
    this.loading.delete(key);
    await this.store(key, value, options);
  }

  private async store(
    key: string,
    value: unknown,
    options: CacheEntryOptions,
  ): Promise<void> {
    try {
      await this.backend.set(key, JSON.stringify(value), this.ttlOf(options));
    } catch (error) {
      this.log.warn('Could not write to the cache', { key, err: error });
    }
  }

  /** Removes the entry under `key`. Throws when the backend fails, so stale values are not served silently. */
  async delete(key: string): Promise<void> {
    this.loading.delete(key);
    await this.backend.delete(key);
  }

  /**
   * The value under `key`, or else the result of `load`, cached. Concurrent
   * calls for the same key in this process share one `load`. A `set()` or
   * `delete()` of the key while it loads wins: the result is returned to
   * those already waiting, but not cached.
   */
  getOrSet<T>(
    key: string,
    load: () => T | Promise<T>,
    options: CacheEntryOptions = {},
  ): Promise<T> {
    const pending = this.loading.get(key);
    if (pending !== undefined) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- calls for one key load one type.
      return pending as Promise<T>;
    }
    const isCurrent = (): boolean => this.loading.get(key) === loaded;
    const loaded = this.load(key, load, async (value) => {
      if (value !== undefined && isCurrent()) {
        await this.store(key, value, options);
      }
    }).finally(() => {
      if (isCurrent()) {
        this.loading.delete(key);
      }
    });
    this.loading.set(key, loaded);
    return loaded;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.backend.close?.();
  }

  private async load<T>(
    key: string,
    load: () => T | Promise<T>,
    store: (value: T) => Promise<void>,
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    const value = await load();
    await store(value);
    return value;
  }

  private ttlOf(options: CacheEntryOptions): number {
    return options.ttl === undefined
      ? this.defaultTtl
      : toMilliseconds(options.ttl, 'cache ttl');
  }
}
