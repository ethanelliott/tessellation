import { inject } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { RedisClient } from './redis.js';

/** A response kept for replay, as `@tessellation/http` stores it. */
export interface RedisIdempotentResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly cookies: readonly string[];
  readonly body?: string;
}

/** What a key holds: a request still running, or its response. */
export type RedisIdempotencyRecord =
  | { readonly state: 'running'; readonly fingerprint: string }
  | {
      readonly state: 'done';
      readonly fingerprint: string;
      readonly response: RedisIdempotentResponse;
    };

/**
 * Keeps idempotency keys for `idempotent()` from `@tessellation/http` in
 * Redis, under `<prefix>:idempotency:`, so every instance sees them.
 *
 * ```ts
 * providers: [provideRedis(), provide(IDEMPOTENCY_STORE, { useClass: RedisIdempotencyStore })];
 * ```
 */
export class RedisIdempotencyStore {
  private readonly client = inject(RedisClient);

  async claim(
    key: string,
    fingerprint: string,
    ttlMs: number,
  ): Promise<RedisIdempotencyRecord | undefined> {
    const redisKey = this.keyOf(key);
    const running: RedisIdempotencyRecord = { state: 'running', fingerprint };
    const claimed = await this.client.redis.set(
      redisKey,
      JSON.stringify(running),
      'PX',
      milliseconds(ttlMs),
      'NX',
    );
    if (claimed === 'OK') {
      return undefined;
    }
    const held = await this.client.redis.get(redisKey);
    if (held === null) {
      return running;
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only this store writes under its prefix.
    const record = JSON.parse(held) as RedisIdempotencyRecord;
    return record;
  }

  async complete(
    key: string,
    record: RedisIdempotencyRecord,
    ttlMs: number,
  ): Promise<void> {
    await this.client.redis.set(
      this.keyOf(key),
      JSON.stringify(record),
      'PX',
      milliseconds(ttlMs),
    );
  }

  async release(key: string): Promise<void> {
    await this.client.redis.del(this.keyOf(key));
  }

  private keyOf(key: string): string {
    return this.client.key(`idempotency:${key}`);
  }
}

dependsOn(RedisIdempotencyStore, RedisClient);

function milliseconds(ttlMs: number): number {
  return Math.max(1, Math.ceil(ttlMs));
}
