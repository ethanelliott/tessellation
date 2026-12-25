import type { LockBackend, LockClaim } from '@tessellation/core/integration';

import type { RedisClient } from './redis.js';

const RENEW = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
end
`;

export class RedisLockBackend implements LockBackend {
  constructor(private readonly client: RedisClient) {}

  async acquire(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    const taken = await this.client.redis.set(
      this.keyOf(name),
      holder,
      'PX',
      Math.ceil(ttlMs),
      'NX',
    );
    return taken === 'OK';
  }

  async renew(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    const renewed = await this.client.redis.eval(
      RENEW,
      1,
      this.keyOf(name),
      holder,
      Math.ceil(ttlMs),
    );
    return renewed === 1;
  }

  async release(name: string, holder: string): Promise<void> {
    await this.client.redis.eval(RELEASE, 1, this.keyOf(name), holder);
  }

  private keyOf(name: string): string {
    return this.client.key(`lock:${name}`);
  }
}
