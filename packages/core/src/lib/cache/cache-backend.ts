import { defineConfig, provideConfig } from '../config/config-section.js';
import { duration, integer, string } from '../config/settings-schema.js';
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

/** Stores cache entries as text. */
export interface CacheBackend {
  get: (key: string) => Promise<string | undefined>;
  /** Stores `value` under `key` for `ttlMs` milliseconds. */
  set: (key: string, value: string, ttlMs: number) => Promise<void>;
  delete: (key: string) => Promise<void>;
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
}

/** Keeps entries in this process, evicting the least recently used past `maxEntries`. */
export class MemoryCacheBackend implements CacheBackend {
  private readonly entries = new Map<string, MemoryEntry>();

  constructor(private readonly maxEntries = 10_000) {}

  /** Number of entries held, including expired ones not yet evicted. */
  get size(): number {
    return this.entries.size;
  }

  get(key: string): Promise<string | undefined> {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(undefined);
    }
    this.entries.delete(key);
    if (entry.expiresAt <= Date.now()) {
      return Promise.resolve(undefined);
    }
    this.entries.set(key, entry);
    return Promise.resolve(entry.value);
  }

  set(key: string, value: string, ttlMs: number): Promise<void> {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) {
        break;
      }
      this.entries.delete(oldest);
    }
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.entries.delete(key);
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.entries.clear();
    return Promise.resolve();
  }
}

export function createCacheBackend(): CacheBackend {
  const settings = inject(CacheConfig);
  if (settings.backend === 'memory') {
    return new MemoryCacheBackend(settings.maxEntries);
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
