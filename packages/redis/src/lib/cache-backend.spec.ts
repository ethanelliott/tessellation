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

  it('loads through when Redis is unreachable', async () => {
    const app = await start();
    const client = app.injector.get(RedisClient);
    client.redis.disconnect();

    expect(
      await app.injector.get(Cache).getOrSet('k', () => 'from source'),
    ).toBe('from source');
  });
});
