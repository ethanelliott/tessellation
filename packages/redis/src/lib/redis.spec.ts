import {
  type Application,
  createApplication,
  HealthService,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import { provideRedis, RedisClient } from '../index.js';

const redisUrl = provided('redisUrl');

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(redis: Record<string, unknown>): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({ redis, logging: { level: 'silent' } }),
      provideRedis(),
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

describe('provideRedis', () => {
  it('connects on start, prefixes keys and reports readiness', async () => {
    const app = await start({ url: redisUrl, prefix: 'test-app' });
    const client = app.injector.get(RedisClient);

    expect(client.key('a:b')).toBe('test-app:a:b');
    expect(await client.redis.ping()).toBe('PONG');
    const report = await app.injector.get(HealthService).readiness();
    expect(report.checks['redis-client'].status).toBe('up');
  });

  it('fails to start when Redis cannot be reached', async () => {
    await expect(
      start({
        url: 'redis://127.0.0.1:1',
        connectAttempts: 1,
        connectTimeout: '200ms',
      }),
    ).rejects.toThrow('Could not connect to Redis.');
  });
});
