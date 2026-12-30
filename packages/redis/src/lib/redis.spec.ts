import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';

import {
  type Application,
  createApplication,
  HealthService,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import { provideRedis, RedisClient, RedisConfig } from '../index.js';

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

  it('leaves no listeners behind when readiness checks fail', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          redis: { url: 'redis://127.0.0.1:1', connectTimeout: '20ms' },
          logging: { level: 'silent' },
        }),
        provideRedis(),
      ],
    });
    const client = app.injector.get(RedisClient);
    const before = client.redis.listenerCount('ready');

    for (let probe = 0; probe < 5; probe += 1) {
      await expect(client.ping()).rejects.toThrow('Not connected');
    }

    await expect.poll(() => client.redis.listenerCount('ready')).toBe(before);
    client.redis.disconnect();
  });

  it('keeps the password out of logs and JSON', () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ redis: { password: 'hunter2' } }),
        provideRedis(),
      ],
    });
    const client = app.injector.get(RedisClient);

    expect(client.redis.options.password).toBe('hunter2');
    expect(JSON.stringify(app.injector.get(RedisConfig))).not.toContain(
      'hunter2',
    );
  });

  it('refuses a URL it cannot read, without its password', async () => {
    const failed = await start({ url: 'redis://:hun/ter2@cache:6379' }).catch(
      (error: unknown) => error,
    );
    expect(inspect(failed)).toContain('redis.url is not a valid URL');
    expect(inspect(failed)).not.toContain('ter2');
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

  it('stops at once while it tries to connect', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          redis: { url: 'redis://127.0.0.1:1', connectAttempts: 100 },
          logging: { level: 'silent' },
        }),
        provideRedis(),
      ],
    });
    const started = app.start();
    await sleep(1000);
    const stoppedAt = performance.now();
    const [start] = await Promise.allSettled([started, app.stop()]);

    expect(start).toMatchObject({ reason: { name: 'ApplicationStateError' } });
    expect(performance.now() - stoppedAt).toBeLessThan(400);
  });
});
