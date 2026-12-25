import { inject } from '@tessellation/core';
import { RATE_LIMIT_STORE, tooManyRequests } from '@tessellation/http';

export class Attempts {
  private readonly store = inject(RATE_LIMIT_STORE);

  constructor(
    private readonly scope: string,
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  async allows(kind: string, who: string): Promise<boolean> {
    return (await this.count(kind, who)) === undefined;
  }

  async check(kind: string, who: string): Promise<void> {
    const resetAt = await this.count(kind, who);
    if (resetAt !== undefined) {
      const seconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
      throw tooManyRequests('Too many attempts. Try again later.', {
        code: 'too_many_attempts',
        headers: { 'retry-after': String(seconds) },
      });
    }
  }

  private async count(kind: string, who: string): Promise<number | undefined> {
    const { count, resetAt } = await this.store.hit(
      `${this.scope}:${kind}:${who}`,
      this.windowMs,
    );
    return count > this.limit ? resetAt : undefined;
  }
}
