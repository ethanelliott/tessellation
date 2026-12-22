import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type Application,
  Cache,
  createApplication,
  provideCache,
  provideConfigValues,
  type Provider,
} from '../../index.js';
import {
  type CacheBackend,
  MemoryCacheBackend,
  provideCacheBackend,
} from '../../integration.js';

const apps: Application[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

function cacheWith(
  cache: Record<string, unknown> = {},
  providers: Provider[] = [],
): Cache {
  const app = createApplication({
    providers: [
      provideConfigValues({ cache, logging: { level: 'silent' } }),
      provideCache(),
      ...providers,
    ],
  });
  apps.push(app);
  return app.injector.get(Cache);
}

class FailingBackend implements CacheBackend {
  get = vi.fn((): Promise<string | undefined> =>
    Promise.reject(new Error('down')),
  );
  set = vi.fn((): Promise<void> => Promise.reject(new Error('down')));
  delete = vi.fn((): Promise<void> => Promise.reject(new Error('down')));
}

describe('Cache', () => {
  it('stores JSON values until their ttl passes', async () => {
    vi.useFakeTimers();
    const cache = cacheWith({ ttl: '1m' });

    await cache.set('user:1', { name: 'Ada', roles: ['admin'] });
    await cache.set('short', 1, { ttl: '1s' });
    await cache.set('nothing', undefined);

    expect(await cache.get('user:1')).toEqual({
      name: 'Ada',
      roles: ['admin'],
    });
    expect(await cache.get('short')).toBe(1);
    expect(await cache.get('nothing')).toBeUndefined();

    vi.advanceTimersByTime(1001);
    expect(await cache.get('short')).toBeUndefined();
    expect(await cache.get('user:1')).toBeDefined();

    vi.advanceTimersByTime(60_000);
    expect(await cache.get('user:1')).toBeUndefined();
  });

  it('hands back copies, so callers cannot change what is cached', async () => {
    const cache = cacheWith();
    await cache.set('list', [1, 2]);

    const first = await cache.get<number[]>('list');
    first?.push(3);

    expect(await cache.get('list')).toEqual([1, 2]);
  });

  it('deletes entries', async () => {
    const cache = cacheWith();
    await cache.set('a', 'b');
    await cache.delete('a');

    expect(await cache.get('a')).toBeUndefined();
  });

  it('loads a missing value once for concurrent callers, then serves it from the cache', async () => {
    const cache = cacheWith();
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { id: 7 };
    });

    const results = await Promise.all([
      cache.getOrSet('project:7', load),
      cache.getOrSet('project:7', load),
      cache.getOrSet('project:7', load),
    ]);
    expect(results).toEqual([{ id: 7 }, { id: 7 }, { id: 7 }]);
    expect(load).toHaveBeenCalledTimes(1);

    expect(await cache.getOrSet('project:7', load)).toEqual({ id: 7 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not cache a value that was deleted or replaced while it loaded', async () => {
    const cache = cacheWith();
    const load = (
      value: string,
    ): PromiseWithResolvers<string> & { result: Promise<string> } => {
      const gate = Promise.withResolvers<string>();
      return Object.assign(gate, {
        result: cache.getOrSet('key', () => gate.promise.then(() => value)),
      });
    };

    const deleted = load('stale');
    await cache.delete('key');
    const fresh = load('fresh');
    fresh.resolve('');
    expect(await fresh.result).toBe('fresh');
    deleted.resolve('');
    expect(await deleted.result).toBe('stale');
    expect(await cache.get('key')).toBe('fresh');

    await cache.delete('key');
    const replaced = load('stale');
    await cache.set('key', 'set');
    replaced.resolve('');
    await replaced.result;
    expect(await cache.get('key')).toBe('set');
  });

  it('does not cache a failed load, so the next call tries again', async () => {
    const cache = cacheWith();
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('flaky'))
      .mockResolvedValueOnce('ok');

    await expect(cache.getOrSet('k', load)).rejects.toThrow('flaky');
    expect(await cache.getOrSet('k', load)).toBe('ok');
  });

  it('caches null, but not undefined', async () => {
    const cache = cacheWith();
    const missing = vi.fn(() => null);
    const nothing = vi.fn(() => undefined);

    await cache.getOrSet('missing', missing);
    await cache.getOrSet('missing', missing);
    await cache.getOrSet('nothing', nothing);
    await cache.getOrSet('nothing', nothing);

    expect(missing).toHaveBeenCalledTimes(1);
    expect(nothing).toHaveBeenCalledTimes(2);
  });

  it('carries on loading when the backend fails, but not when deleting', async () => {
    const backend = new FailingBackend();
    const cache = cacheWith({ backend: 'flaky' }, [
      provideCacheBackend('flaky', () => backend),
    ]);

    expect(await cache.getOrSet('k', () => 'loaded')).toBe('loaded');
    expect(backend.get).toHaveBeenCalledTimes(1);
    expect(backend.set).toHaveBeenCalledTimes(1);
    await expect(cache.delete('k')).rejects.toThrow('down');
  });

  it('names the backends it knows when cache.backend is not provided', () => {
    expect(() => cacheWith({ backend: 'redis' })).toThrow(
      'cache.backend is "redis", which is not provided. Provided: memory.',
    );
  });
});

describe('MemoryCacheBackend', () => {
  it('evicts the least recently used entry past maxEntries', async () => {
    const backend = new MemoryCacheBackend(2);
    await backend.set('a', '1', 60_000);
    await backend.set('b', '2', 60_000);
    await backend.get('a');
    await backend.set('c', '3', 60_000);

    expect(backend.size).toBe(2);
    expect(await backend.get('a')).toBe('1');
    expect(await backend.get('b')).toBeUndefined();
    expect(await backend.get('c')).toBe('3');
  });

  it('honours cache.maxEntries', async () => {
    const cache = cacheWith({ maxEntries: 1 });
    await cache.set('a', 1);
    await cache.set('b', 2);

    expect(await cache.get('a')).toBeUndefined();
    expect(await cache.get('b')).toBe(2);
  });
});
