import type {
  CacheBackend,
  TaggedEntryOptions,
} from '@tessellation/core/integration';

import type { RedisClient } from './redis.js';

const SET_TAGGED = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local ttl = tonumber(ARGV[2])
redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
for index = 2, #KEYS do
  redis.call('ZREMRANGEBYSCORE', KEYS[index], '-inf', now)
  redis.call('ZADD', KEYS[index], now + ttl, KEYS[1])
  if redis.call('PTTL', KEYS[index]) < ttl then
    redis.call('PEXPIRE', KEYS[index], ttl)
  end
end
`;
const BATCH = 500;

/** Keeps cache entries in Redis under `<prefix>:cache:`, shared by every instance. */
export class RedisCacheBackend implements CacheBackend {
  constructor(private readonly client: RedisClient) {}

  async get(key: string): Promise<string | undefined> {
    const value = await this.client.redis.get(this.keyOf(key));
    return value ?? undefined;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    await this.client.redis.set(
      this.keyOf(key),
      value,
      'PX',
      milliseconds(ttlMs),
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.redis.del(this.keyOf(key));
  }

  async setTagged(
    key: string,
    value: string,
    { ttlMs, tags }: TaggedEntryOptions,
  ): Promise<void> {
    const keys = [
      this.keyOf(key),
      ...new Set(tags.map((tag) => this.tagKeyOf(tag))),
    ];
    await this.client.redis.eval(
      SET_TAGGED,
      keys.length,
      ...keys,
      value,
      milliseconds(ttlMs),
    );
  }

  async deleteByTag(tag: string): Promise<void> {
    const { redis } = this.client;
    const index = this.tagKeyOf(tag);
    let keys: string[];
    do {
      keys = await redis.zrange(index, 0, BATCH - 1);
      if (keys.length > 0) {
        await redis
          .multi()
          .del(...keys)
          .zrem(index, ...keys)
          .exec();
      }
    } while (keys.length === BATCH);
  }

  private tagKeyOf(tag: string): string {
    return this.client.key(`cache-tag:${tag}`);
  }

  private keyOf(key: string): string {
    return this.client.key(`cache:${key}`);
  }
}

function milliseconds(ttlMs: number): number {
  return Math.max(1, Math.ceil(ttlMs));
}
