import {
  type Application,
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import { provideRedis, RedisClient, RedisRateLimitStore } from '../index.js';

const redisUrl = provided('redisUrl');

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  prefix: string,
  logs: LogRecord[] = [],
): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({ redis: { url: redisUrl, prefix } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideRedis(),
      RedisRateLimitStore,
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

describe('RedisRateLimitStore', () => {
  it('shares counts between instances, in a window that expires', async () => {
    const prefix = `test-${crypto.randomUUID()}`;
    const one = (await start(prefix)).injector.get(RedisRateLimitStore);
    const app = await start(prefix);
    const two = app.injector.get(RedisRateLimitStore);
    const started = Date.now();

    expect((await one.hit('login:10.0.0.1', 60_000)).count).toBe(1);
    const second = await two.hit('login:10.0.0.1', 60_000);
    expect(second.count).toBe(2);
    expect(second.resetAt).toBeGreaterThan(started + 55_000);
    expect(second.resetAt).toBeLessThanOrEqual(Date.now() + 60_000);
    expect((await two.hit('login:10.0.0.2', 60_000)).count).toBe(1);

    const { redis } = app.injector.get(RedisClient);
    const keys = await redis.keys(`${prefix}:*`);
    expect(keys.toSorted()).toEqual([
      `${prefix}:rate-limit:login:10.0.0.1`,
      `${prefix}:rate-limit:login:10.0.0.2`,
    ]);
    await redis.del(...keys);
  });

  it('starts a new window once the last one expires', async () => {
    const app = await start(`test-${crypto.randomUUID()}`);
    const store = app.injector.get(RedisRateLimitStore);

    await store.hit('short', 50);
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect((await store.hit('short', 50)).count).toBe(1);
  });

  it('lets requests through, warning once, while Redis is unreachable', async () => {
    const logs: LogRecord[] = [];
    const app = await start(`test-${crypto.randomUUID()}`, logs);
    app.injector.get(RedisClient).redis.disconnect();
    const store = app.injector.get(RedisRateLimitStore);

    for (let index = 0; index < 3; index += 1) {
      expect((await store.hit('anyone', 60_000)).count).toBe(0);
    }
    expect(
      logs.filter((record) => record.message.startsWith('Could not count')),
    ).toHaveLength(1);
  });
});
