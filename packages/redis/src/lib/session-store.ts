import { inject } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { RedisClient } from './redis.js';

/** Who a session belongs to, as `@tessellation/http` stores it. */
export interface RedisSessionPrincipal {
  readonly id: string;
  readonly roles: readonly string[];
  readonly claims: Readonly<Record<string, unknown>>;
}

/** A session, as `@tessellation/http` stores it. */
export interface RedisStoredSession {
  readonly principal: RedisSessionPrincipal;
  readonly createdAt: number;
  readonly renewedAt: number;
  readonly expiresAt: number;
}

const CREATE = `
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[3])
redis.call('ZADD', KEYS[2], ARGV[4], KEYS[1])
local last = redis.call('ZRANGE', KEYS[2], -1, -1, 'WITHSCORES')
redis.call('PEXPIREAT', KEYS[2], last[2])
`;

/**
 * Keeps sessions for `sessionAuth()` from `@tessellation/http` in Redis,
 * under `<prefix>:session:`, so every instance sees them and they outlive a
 * restart.
 *
 * ```ts
 * providers: [provideRedis(), provide(SESSION_STORE, { useClass: RedisSessionStore })];
 * ```
 */
export class RedisSessionStore {
  private readonly client = inject(RedisClient);

  async get(key: string): Promise<RedisStoredSession | undefined> {
    const held = await this.client.redis.get(this.keyOf(key));
    if (held === null) {
      return undefined;
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only this store writes under its prefix.
    return JSON.parse(held) as RedisStoredSession;
  }

  async create(
    key: string,
    session: RedisStoredSession,
    ttlMs: number,
  ): Promise<void> {
    await this.client.redis.eval(
      CREATE,
      2,
      this.keyOf(key),
      this.ownedBy(session.principal.id),
      JSON.stringify(session),
      milliseconds(ttlMs),
      Date.now(),
      Math.ceil(session.expiresAt),
    );
  }

  async renew(
    key: string,
    session: RedisStoredSession,
    ttlMs: number,
  ): Promise<boolean> {
    const renewed = await this.client.redis.set(
      this.keyOf(key),
      JSON.stringify(session),
      'PX',
      milliseconds(ttlMs),
      'XX',
    );
    return renewed === 'OK';
  }

  async delete(key: string): Promise<void> {
    await this.client.redis.del(this.keyOf(key));
  }

  async deleteFor(principalId: string, exceptKey?: string): Promise<void> {
    const { redis } = this.client;
    const owned = this.ownedBy(principalId);
    const kept = exceptKey === undefined ? undefined : this.keyOf(exceptKey);
    const keys = (await redis.zrange(owned, 0, -1)).filter(
      (key) => key !== kept,
    );
    if (keys.length > 0) {
      await redis
        .multi()
        .del(...keys)
        .zrem(owned, ...keys)
        .exec();
    }
  }

  private ownedBy(principalId: string): string {
    return this.client.key(`sessions-of:${principalId}`);
  }

  private keyOf(key: string): string {
    return this.client.key(`session:${key}`);
  }
}

dependsOn(RedisSessionStore, RedisClient);

function milliseconds(ttlMs: number): number {
  return Math.max(1, Math.ceil(ttlMs));
}
