import { currentSignal, uninterruptible } from '../async/interruptible.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { Logger } from '../logging/logger.js';
import type { Json } from '../util/json-type.js';
import { untilAborted } from '../util/timing.js';
import { CacheConfig, createCacheBackend } from './cache-backend.js';
import {
  type CachedValue,
  decodeCached,
  encodeCached,
} from './cached-value.js';

/** Options for an entry. */
export interface CacheEntryOptions {
  /** How long the entry lives. Defaults to `cache.ttl`. */
  ttl?: Duration;
  /** Names the entry is filed under, for `deleteByTag()`: `['customer:7']`. */
  tags?: readonly string[];
}

/** Options for an entry that `getOrSet()` loads. */
export interface CacheLoadOptions extends CacheEntryOptions {
  /**
   * How long after `ttl` a call still gets the old value at once, while one
   * load per process replaces it in the background. A load that fails is
   * logged and tried again by the next call. It runs in the context of the
   * call that started it but may outlast it, so must not rely on that call's
   * transaction. Defaults to 0: callers wait for the load.
   */
  staleFor?: Duration;
}

interface Load {
  readonly tags: readonly string[];
}

interface PendingLoad extends Load {
  readonly result: Promise<unknown>;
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
  private readonly loading = new Map<string, PendingLoad>();
  private readonly refreshing = new Map<string, Load>();

  /** The value under `key`, or undefined when there is none, its `ttl` has passed or the backend fails. */
  async get<T>(key: string): Promise<T | undefined> {
    const cached = await this.read(key);
    return cached === undefined || cached.stale
      ? undefined
      : // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the type it stored under this key.
        (cached.value as T);
  }

  /** Stores `value` under `key`. Logs and carries on when the backend fails. */
  async set(
    key: string,
    value: unknown,
    options: CacheEntryOptions = {},
  ): Promise<void> {
    this.checkTags(options);
    if (value === undefined) {
      return;
    }
    this.forget(key);
    await this.store(key, value, options);
  }

  /** Removes the entry under `key`. Throws when the backend fails, so stale values are not served silently. */
  async delete(key: string): Promise<void> {
    this.forget(key);
    await this.backend.delete(key);
  }

  /**
   * Removes every entry stored with `tag`. Throws when the backend fails, so
   * stale values are not served silently.
   *
   * ```ts
   * await cache.getOrSet(`invoice:${id}`, load, { tags: [`customer:${customerId}`] });
   * await cache.deleteByTag(`customer:${customerId}`);
   * ```
   */
  async deleteByTag(tag: string): Promise<void> {
    const { backend } = this;
    if (backend.deleteByTag === undefined) {
      throw noTags();
    }
    for (const loads of [this.loading, this.refreshing]) {
      for (const [key, load] of loads) {
        if (load.tags.includes(tag)) {
          loads.delete(key);
        }
      }
    }
    await backend.deleteByTag(tag);
  }

  /**
   * The value under `key`, or else the result of `load`, cached. Concurrent
   * calls for the same key in this process share one `load`. A `set()`,
   * `delete()` or `deleteByTag()` of the key while it loads wins: the result
   * is returned to those already waiting, but not cached.
   *
   * A load is not interrupted by `interruptible()`, since others may wait for
   * it, but the caller then stops waiting.
   *
   * It returns a copy, as JSON keeps it, whether it was cached or not: a `Date`
   * is a string.
   */
  getOrSet<T>(
    key: string,
    load: () => T | Promise<T>,
    options: CacheLoadOptions = {},
  ): Promise<Json<T>> {
    this.checkTags(options);
    return untilAborted(
      () => uninterruptible(() => this.sharedLoad(key, load, options)),
      currentSignal(),
    );
  }

  private sharedLoad<T>(
    key: string,
    load: () => T | Promise<T>,
    options: CacheLoadOptions,
  ): Promise<Json<T>> {
    const pending = this.loading.get(key);
    if (pending !== undefined) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- calls for one key load one type.
      return pending.result as Promise<Json<T>>;
    }
    const current: { load?: PendingLoad } = {};
    const isCurrent = (): boolean => this.loading.get(key) === current.load;
    const result = this.readOrLoad(key, load, {
      options,
      isCurrent,
    }).finally(() => {
      if (isCurrent()) {
        this.loading.delete(key);
      }
    });
    current.load = { tags: options.tags ?? [], result };
    this.loading.set(key, current.load);
    return result;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.loading.clear();
    this.refreshing.clear();
    await this.backend.close?.();
  }

  private async readOrLoad<T>(
    key: string,
    load: () => T | Promise<T>,
    {
      options,
      isCurrent,
    }: { options: CacheLoadOptions; isCurrent: () => boolean },
  ): Promise<Json<T>> {
    const cached = await this.read(key);
    if (cached === undefined) {
      return this.loadAndStore(key, load, { options, isCurrent });
    }
    if (cached.stale && isCurrent()) {
      this.refresh(key, load, options);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- calls for one key load one type.
    return cached.value as Json<T>;
  }

  private refresh(
    key: string,
    load: () => unknown,
    options: CacheLoadOptions,
  ): void {
    if (this.refreshing.has(key)) {
      return;
    }
    const current: Load = { tags: options.tags ?? [] };
    const isCurrent = (): boolean => this.refreshing.get(key) === current;
    this.refreshing.set(key, current);
    void this.loadAndStore(key, load, { options, isCurrent })
      .catch((error: unknown) => {
        if (isCurrent()) {
          this.log.warn('Could not refresh a cached value', {
            key,
            err: error,
          });
        }
      })
      .finally(() => {
        if (isCurrent()) {
          this.refreshing.delete(key);
        }
      });
  }

  private async loadAndStore<T>(
    key: string,
    load: () => T | Promise<T>,
    {
      options,
      isCurrent,
    }: { options: CacheLoadOptions; isCurrent: () => boolean },
  ): Promise<Json<T>> {
    const value: T = await load();
    if (value !== undefined && isCurrent()) {
      await this.store(key, value, options);
    }
    return copyOf(value);
  }

  private async read(key: string): Promise<CachedValue | undefined> {
    try {
      const text = await this.backend.get(key);
      return text === undefined ? undefined : decodeCached(text);
    } catch (error) {
      this.log.warn('Could not read from the cache', { key, err: error });
      return undefined;
    }
  }

  private async store(
    key: string,
    value: unknown,
    { ttl, staleFor, tags = [] }: CacheLoadOptions,
  ): Promise<void> {
    try {
      const fresh =
        ttl === undefined ? this.defaultTtl : toMilliseconds(ttl, 'cache ttl');
      const stale =
        staleFor === undefined ? 0 : toMilliseconds(staleFor, 'cache staleFor');
      const text = encodeCached(
        value,
        stale > 0 ? Date.now() + fresh : undefined,
      );
      const ttlMs = fresh + stale;
      await (tags.length === 0
        ? this.backend.set(key, text, ttlMs)
        : this.backend.setTagged?.(key, text, { ttlMs, tags }));
    } catch (error) {
      this.log.warn('Could not write to the cache', { key, err: error });
    }
  }

  private checkTags({ tags = [] }: CacheEntryOptions): void {
    if (tags.length > 0 && this.backend.setTagged === undefined) {
      throw noTags();
    }
  }

  private forget(key: string): void {
    this.loading.delete(key);
    this.refreshing.delete(key);
  }
}

dependsOn(Cache, CacheConfig);

function noTags(): Error {
  return new Error(
    'This cache backend has no tags: it needs setTagged() and deleteByTag().',
  );
}

function copyOf<T>(value: T): Json<T> {
  try {
    const text: unknown = JSON.stringify(value);
    const copy: unknown =
      typeof text === 'string' ? JSON.parse(text) : undefined;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Json is what this does to a type.
    return copy as Json<T>;
    // eslint-disable-next-line tessellation/require-error-cause -- store() logs that the value cannot be written as JSON.
  } catch {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- there is no copy to give.
    return value as Json<T>;
  }
}
