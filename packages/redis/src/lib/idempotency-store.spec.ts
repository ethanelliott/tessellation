import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import { provideRedis, RedisClient, RedisIdempotencyStore } from '../index.js';

const redisUrl = provided('redisUrl');

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(prefix: string): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        redis: { url: redisUrl, prefix },
        logging: { level: 'silent' },
      }),
      provideRedis(),
      RedisIdempotencyStore,
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

const response = {
  status: 201,
  headers: { 'content-type': 'application/json' },
  cookies: [],
  body: Buffer.from('{"id":1}').toString('base64'),
};

describe('RedisIdempotencyStore', () => {
  it('lets one instance claim a key, and shows the others what it holds', async () => {
    const prefix = `idem-${crypto.randomUUID()}`;
    const first = (await start(prefix)).injector.get(RedisIdempotencyStore);
    const second = (await start(prefix)).injector.get(RedisIdempotencyStore);

    expect(await first.claim('k', 'fp', 60_000)).toBeUndefined();
    expect(await second.claim('k', 'fp', 60_000)).toEqual({
      state: 'running',
      fingerprint: 'fp',
    });

    await first.complete(
      'k',
      { state: 'done', fingerprint: 'fp', response },
      60_000,
    );
    expect(await second.claim('k', 'fp', 60_000)).toEqual({
      state: 'done',
      fingerprint: 'fp',
      response,
    });

    await second.release('k');
    expect(await first.claim('k', 'fp', 60_000)).toBeUndefined();
  });

  it('keeps keys under the prefix with the given ttl', async () => {
    const prefix = `idem-${crypto.randomUUID()}`;
    const app = await start(prefix);
    const store = app.injector.get(RedisIdempotencyStore);

    await store.claim('k', 'fp', 30_000);

    const ttl = await app.injector
      .get(RedisClient)
      .redis.pttl(`${prefix}:idempotency:k`);
    expect(ttl).toBeGreaterThan(29_000);
    expect(ttl).toBeLessThanOrEqual(30_000);
  });

  it('frees a claim when its lock expires', async () => {
    const store = (await start(`idem-${crypto.randomUUID()}`)).injector.get(
      RedisIdempotencyStore,
    );

    await store.claim('k', 'fp', 30);
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(await store.claim('k', 'fp', 30)).toBeUndefined();
  });
});
