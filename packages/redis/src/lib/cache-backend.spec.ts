import {
  type Application,
  Cache,
  createApplication,
  provideCache,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import { provideRedis, RedisClient } from '../index.js';

const redisUrl = provided('redisUrl');

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  redis: Record<string, unknown> = {},
): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        redis: {
          url: redisUrl,
          prefix: `cache-${crypto.randomUUID()}`,
          ...redis,
        },
        cache: { backend: 'redis' },
        logging: { level: 'silent' },
      }),
      provideCache(),
      provideRedis(),
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

describe('RedisCacheBackend', () => {
  it('shares entries between instances, under the prefix, with a TTL', async () => {
    const first = await start({ prefix: 'shared-cache' });
    const second = await start({ prefix: 'shared-cache' });
    const client = first.injector.get(RedisClient);

    await first.injector
      .get(Cache)
      .set('user:1', { name: 'Ada' }, { ttl: '1m' });

    expect(await second.injector.get(Cache).get('user:1')).toEqual({
      name: 'Ada',
    });
    const ttl = await client.redis.pttl('shared-cache:cache:user:1');
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(60_000);

    await second.injector.get(Cache).delete('user:1');
    expect(await first.injector.get(Cache).get('user:1')).toBeUndefined();
  });

  it('expires entries', async () => {
    const cache = (await start()).injector.get(Cache);
    await cache.set('short', 1, { ttl: '50ms' });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(await cache.get('short')).toBeUndefined();
  });

  it('removes tagged entries for every instance', async () => {
    const prefix = `tags-${crypto.randomUUID()}`;
    const [first, second] = await Promise.all([
      start({ prefix }),
      start({ prefix }),
    ]);
    const cache = first.injector.get(Cache);
    const many = Array.from({ length: 1200 }, (_, index) => `many:${index}`);
    await Promise.all(
      many.map((key) => cache.set(key, 1, { tags: ['many', 'all'] })),
    );
    await cache.set('kept', 'yes', { tags: ['all'] });

    await second.injector.get(Cache).deleteByTag('many');

    const left = await Promise.all(many.map((key) => cache.get(key)));
    expect(left.filter((value) => value !== undefined)).toEqual([]);
    expect(await cache.get('kept')).toBe('yes');
    await cache.deleteByTag('all');
    expect(await cache.get('kept')).toBeUndefined();
    expect(
      await first.injector.get(RedisClient).redis.keys(`${prefix}:*`),
    ).toEqual([]);
  });

  it('keeps a tag as long as its longest entry, without the expired ones', async () => {
    const app = await start({ prefix: 'tag-index' });
    const cache = app.injector.get(Cache);
    const { redis } = app.injector.get(RedisClient);
    await cache.set('short', 1, { ttl: '50ms', tags: ['t'] });
    await cache.set('long', 1, { ttl: '10m', tags: ['t'] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await cache.set('mid', 1, { ttl: '1m', tags: ['t'] });

    expect(await redis.zrange('tag-index:cache-tag:t', 0, -1)).toEqual([
      'tag-index:cache:mid',
      'tag-index:cache:long',
    ]);
    expect(await redis.pttl('tag-index:cache-tag:t')).toBeGreaterThan(590_000);
    await cache.deleteByTag('t');
  });

  it('shares stale values, and refreshes them', async () => {
    const cache = (await start()).injector.get(Cache);
    const options = { ttl: '50ms', staleFor: '1m' } as const;
    await cache.getOrSet('k', () => 'old', options);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(await cache.getOrSet('k', () => 'new', { staleFor: '1m' })).toBe(
      'old',
    );
    await expect.poll(() => cache.get('k')).toBe('new');
  });

  it('loads through when Redis is unreachable', async () => {
    const app = await start();
    const client = app.injector.get(RedisClient);
    client.redis.disconnect();

    expect(
      await app.injector.get(Cache).getOrSet('k', () => 'from source'),
    ).toBe('from source');
  });
});
