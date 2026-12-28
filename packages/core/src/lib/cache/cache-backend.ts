import { defineConfig, provideConfig } from '../config/config-section.js';
import { integer } from '../config/numeric-settings.js';
import { duration, size, string, toBytes } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** The `cache` config section. */
export const CacheConfig = defineConfig(
  'cache',
  {
    /**
     * Where entries live: `memory` keeps them in this process; a backend such
     * as `redis` shares them between instances.
     */
    backend: string(/^[\w-]+$/, 'a backend name').default('memory'),
    /** How long entries live when no `ttl` is given. */
    ttl: duration().default('5m'),
    /** Entries the memory backend holds before evicting the least recently used. */
    maxEntries: integer(1, 100_000_000).default(10_000),
    /**
     * How much the entries of the memory backend may take up before it evicts
     * the least recently used. A larger value is not kept.
     */
    maxSize: size().default('100mb'),
  },
  { registeredBy: 'provideCache()' },
);

/**
 * Lets the application inject `Cache`, configured by the `cache` section.
 *
 * ```ts
 * createApplication({ providers: [provideCache()] })
 * ```
 */
export function provideCache(): Provider[] {
  return provideConfig(CacheConfig);
}

/** How a backend stores an entry with tags. */
export interface TaggedEntryOptions {
  readonly ttlMs: number;
  readonly tags: readonly string[];
}

/** Stores cache entries as text. */
export interface CacheBackend {
  get: (key: string) => Promise<string | undefined>;
  /** Stores `value` under `key` for `ttlMs` milliseconds. */
  set: (key: string, value: string, ttlMs: number) => Promise<void>;
  delete: (key: string) => Promise<void>;
  /** Stores a value as `set` does, filed under `tags` for `deleteByTag`. Left out, the cache refuses tags. */
  setTagged?: (
    key: string,
    value: string,
    options: TaggedEntryOptions,
  ) => Promise<void>;
  /** Removes every entry whose latest value was stored with `tag`. */
  deleteByTag?: (tag: string) => Promise<void>;
  /** Releases what the backend holds. */
  close?: () => Promise<void>;
}

/** A cache backend that `cache.backend` can name. */
export interface CacheBackendProvider {
  readonly name: string;
  /** Creates the backend, in the injection context. */
  readonly create: () => CacheBackend;
}

const CACHE_BACKENDS = new InjectionToken<CacheBackendProvider[]>(
  'CACHE_BACKENDS',
);

/**
 * Adds a cache backend that `cache.backend` can choose.
 *
 * ```ts
 * provideCacheBackend('redis', () => new RedisCacheBackend())
 * ```
 */
export function provideCacheBackend(
  name: string,
  create: () => CacheBackend,
): Provider {
  return provide(CACHE_BACKENDS, { useValue: { name, create }, multi: true });
}

interface MemoryEntry {
  readonly value: string;
  readonly expiresAt: number;
  readonly tags: readonly string[];
  readonly bytes: number;
}

/** Keeps entries in this process, evicting the least recently used past `maxEntries` or `maxSize` bytes. */
export class MemoryCacheBackend implements CacheBackend {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly tagged = new Map<string, Set<string>>();

  private bytes = 0;

  constructor(
    private readonly maxEntries = 10_000,
    private readonly maxSize = toBytes('100mb', 'maxSize'),
  ) {}

  /** Number of entries held, including expired ones not yet evicted. */
  get size(): number {
    return this.entries.size;
  }

  get(key: string): Promise<string | undefined> {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(undefined);
    }
    if (entry.expiresAt <= Date.now()) {
      this.remove(key);
      return Promise.resolve(undefined);
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return Promise.resolve(entry.value);
  }

  set(key: string, value: string, ttlMs: number): Promise<void> {
    return this.setTagged(key, value, { ttlMs, tags: [] });
  }

  setTagged(
    key: string,
    value: string,
    { ttlMs, tags }: TaggedEntryOptions,
  ): Promise<void> {
    this.remove(key);
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(value);
    if (bytes > this.maxSize) {
      return Promise.resolve();
    }
    this.entries.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
      tags,
      bytes,
    });
    this.bytes += bytes;
    for (const tag of tags) {
      const keys = this.tagged.get(tag) ?? new Set();
      this.tagged.set(tag, keys.add(key));
    }
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.bytes <= this.maxSize) {
        break;
      }
      this.remove(oldest);
    }
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.remove(key);
    return Promise.resolve();
  }

  deleteByTag(tag: string): Promise<void> {
    for (const key of [...(this.tagged.get(tag) ?? [])]) {
      this.remove(key);
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.entries.clear();
    this.tagged.clear();
    this.bytes = 0;
    return Promise.resolve();
  }

  private remove(key: string): void {
    const { tags = [], bytes = 0 } = this.entries.get(key) ?? {};
    this.entries.delete(key);
    this.bytes -= bytes;
    for (const tag of tags) {
      const keys = this.tagged.get(tag);
      keys?.delete(key);
      if (keys?.size === 0) {
        this.tagged.delete(tag);
      }
    }
  }
}

export function createCacheBackend(): CacheBackend {
  const settings = inject(CacheConfig);
  if (settings.backend === 'memory') {
    return new MemoryCacheBackend(settings.maxEntries, settings.maxSize);
  }
  const providers = inject(CACHE_BACKENDS, { optional: true }) ?? [];
  const provider = providers.find(
    (candidate) => candidate.name === settings.backend,
  );
  if (provider === undefined) {
    const known = ['memory', ...providers.map((candidate) => candidate.name)];
    throw new Error(
      `cache.backend is "${settings.backend}", which is not provided. Provided: ${known.join(', ')}. The redis backend comes with provideRedis() from @tessellation/redis.`,
    );
  }
  return provider.create();
}
