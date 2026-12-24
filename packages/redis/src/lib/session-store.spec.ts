import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import {
  provideRedis,
  RedisClient,
  RedisSessionStore,
  type RedisStoredSession,
} from '../index.js';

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
      RedisSessionStore,
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

function sessionOf(id: string, lifetimeMs = 60_000): RedisStoredSession {
  const now = Date.now();
  return {
    principal: { id, roles: ['cook'], claims: { plan: 'pro' } },
    createdAt: now,
    renewedAt: now,
    expiresAt: now + lifetimeMs,
  };
}

describe('RedisSessionStore', () => {
  it('shares sessions between instances until they are deleted', async () => {
    const prefix = `sessions-${crypto.randomUUID()}`;
    const first = (await start(prefix)).injector.get(RedisSessionStore);
    const second = (await start(prefix)).injector.get(RedisSessionStore);
    const session = sessionOf('ada');

    expect(await second.get('a')).toBeUndefined();
    await first.create('a', session, 60_000);
    expect(await second.get('a')).toEqual(session);

    const renewed = { ...session, renewedAt: session.renewedAt + 5 };
    expect(await second.renew('a', renewed, 60_000)).toBe(true);
    expect(await first.get('a')).toEqual(renewed);

    await second.delete('a');
    expect(await first.get('a')).toBeUndefined();
    expect(await first.renew('a', renewed, 60_000)).toBe(false);
    expect(await first.get('a')).toBeUndefined();
  });

  it('ends every session of one principal, but for one', async () => {
    const app = await start(`sessions-${crypto.randomUUID()}`);
    const store = app.injector.get(RedisSessionStore);
    await store.create('a', sessionOf('ada'), 60_000);
    await store.create('b', sessionOf('ada'), 60_000);
    await store.create('c', sessionOf('bo'), 60_000);

    await store.deleteFor('ada', 'b');
    expect(await store.get('a')).toBeUndefined();
    expect(await store.get('b')).toBeDefined();
    await store.deleteFor('ada');
    expect(await store.get('b')).toBeUndefined();
    expect(await store.get('c')).toBeDefined();
    await store.deleteFor('nobody');
  });

  it('lets Redis expire sessions, and the list of them', async () => {
    const app = await start(`sessions-${crypto.randomUUID()}`);
    const store = app.injector.get(RedisSessionStore);
    const client = app.injector.get(RedisClient);
    const { redis } = client;

    await store.create('long', sessionOf('ada', 60_000), 30_000);
    await store.create('short', sessionOf('ada', 1000), 1000);

    expect(await redis.pttl(client.key('session:long'))).toBeLessThanOrEqual(
      30_000,
    );
    expect(await redis.pttl(client.key('sessions-of:ada'))).toBeGreaterThan(
      55_000,
    );
  });
});
