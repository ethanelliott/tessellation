import {
  createApplication,
  Locks,
  LockTimeoutError,
  provideConfigValues,
  provideLocks,
} from '@tessellation/core';
import {
  describe,
  expect,
  it,
  onTestFinished,
  inject as provided,
} from 'vitest';

import { provideRedis, RedisClient } from '../index.js';

const redisUrl = provided('redisUrl');

interface Instance {
  readonly locks: Locks;
  readonly client: RedisClient;
}

async function start(prefix: string): Promise<Instance> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        redis: { url: redisUrl, prefix },
        locks: { backend: 'redis', ttl: '1s' },
        logging: { level: 'silent' },
      }),
      provideLocks(),
      provideRedis(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return {
    locks: app.injector.get(Locks),
    client: app.injector.get(RedisClient),
  };
}

describe('locks.backend: redis', () => {
  it('keeps work on one instance at a time', async () => {
    const prefix = `locks-${crypto.randomUUID()}`;
    const [first, second] = await Promise.all([start(prefix), start(prefix)]);

    await first.locks.run('a', async () => {
      const ttl = await first.client.redis.pttl(`${prefix}:lock:a`);
      expect(ttl).toBeGreaterThan(500);
      expect(ttl).toBeLessThanOrEqual(1000);
      expect(await second.locks.tryRun('a', () => 1)).toBeUndefined();
      await expect(
        second.locks.run('a', () => 1, { wait: '30ms' }),
      ).rejects.toBeInstanceOf(LockTimeoutError);
    });
    expect(await second.locks.tryRun('a', () => 1)).toBe(1);
  });

  it('holds the lock past its ttl, and tells when it is lost', async () => {
    const prefix = `locks-${crypto.randomUUID()}`;
    const [first, second] = await Promise.all([start(prefix), start(prefix)]);

    await first.locks.run('a', async (signal) => {
      await new Promise((resolve) => setTimeout(resolve, 1300));
      expect(signal.aborted).toBe(false);
      expect(await second.locks.tryRun('a', () => 1)).toBeUndefined();

      await first.client.redis.set(`${prefix}:lock:a`, 'someone else');
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(signal.aborted).toBe(true);
    });
    expect(await first.client.redis.get(`${prefix}:lock:a`)).toBe(
      'someone else',
    );
  });
});
