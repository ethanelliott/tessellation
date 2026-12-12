import type { CacheBackend } from '@tessellation/core/integration';

import type { RedisClient } from './redis.js';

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
      Math.max(1, Math.ceil(ttlMs)),
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.redis.del(this.keyOf(key));
  }

  private keyOf(key: string): string {
    return this.client.key(`cache:${key}`);
  }
}
