import { inject, Logger } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { RedisClient } from './redis.js';

const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return {count, redis.call('PTTL', KEYS[1])}
`;

/** Requests counted in a window, and when it ends in epoch milliseconds. */
export interface RedisRateLimitHit {
  readonly count: number;
  readonly resetAt: number;
}

/**
 * Fixed-window rate limit counts in Redis, shared by every instance: a
 * `RateLimitStore` for `@tessellation/http`. While Redis cannot be reached,
 * requests are let through and a warning is logged. Needs `provideRedis()`.
 *
 * ```ts
 * providers: [
 *   provideRedis(),
 *   provide(RATE_LIMIT_STORE, { useClass: RedisRateLimitStore }),
 * ];
 * ```
 */
export class RedisRateLimitStore {
  private readonly client = inject(RedisClient);
  private readonly log = inject(Logger).child('redis.rate-limits');
  private failing = false;

  /** Counts a request for `key` in a window of `windowMs`. */
  async hit(key: string, windowMs: number): Promise<RedisRateLimitHit> {
    try {
      const [count, ttl] = await this.count(key, windowMs);
      this.failing = false;
      return { count, resetAt: Date.now() + Math.max(ttl, 0) };
    } catch (error) {
      if (!this.failing) {
        this.failing = true;
        this.log.warn('Could not count a request; letting requests through', {
          err: error,
        });
      }
      return { count: 0, resetAt: Date.now() + windowMs };
    }
  }

  private async count(
    key: string,
    windowMs: number,
  ): Promise<[number, number]> {
    const result: unknown = await this.client.redis.eval(
      HIT,
      1,
      this.client.key(`rate-limit:${key}`),
      Math.ceil(windowMs),
    );
    if (
      !Array.isArray(result) ||
      typeof result[0] !== 'number' ||
      typeof result[1] !== 'number'
    ) {
      throw new TypeError('Redis answered a rate limit hit unexpectedly.');
    }
    return [result[0], result[1]];
  }
}

dependsOn(RedisRateLimitStore, RedisClient);
