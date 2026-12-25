import type { Logger } from '../logging/logger.js';
import type { LockBackend, LockClaim } from './lock-backend.js';

const RENEWALS_PER_TTL = 3;

export interface HeldLock extends LockClaim {
  readonly name: string;
}

export class Lease {
  private readonly lost = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly interval: number;
  private heldUntil: number;
  private ended = false;

  constructor(
    private readonly lock: HeldLock,
    private readonly backend: LockBackend,
    private readonly log: Logger,
  ) {
    this.interval = lock.ttlMs / RENEWALS_PER_TTL;
    this.heldUntil = performance.now() + lock.ttlMs;
    this.timer = setInterval(() => void this.renew(), this.interval);
    this.timer.unref();
  }

  get signal(): AbortSignal {
    return this.lost.signal;
  }

  async end(): Promise<void> {
    this.ended = true;
    clearInterval(this.timer);
    try {
      await this.backend.release(this.lock.name, this.lock.holder);
    } catch (error) {
      this.log.warn('Could not release a lock; it frees itself after its ttl', {
        lock: this.lock.name,
        err: error,
      });
    }
  }

  private async renew(): Promise<void> {
    const startedAt = performance.now();
    try {
      if (await this.backend.renew(this.lock.name, this.lock)) {
        this.heldUntil = startedAt + this.lock.ttlMs;
      } else {
        this.lose();
      }
    } catch (error) {
      this.log.warn('Could not renew a lock', {
        lock: this.lock.name,
        err: error,
      });
      if (performance.now() + this.interval >= this.heldUntil) {
        this.lose();
      }
    }
  }

  private lose(): void {
    if (this.ended) {
      return;
    }
    clearInterval(this.timer);
    const { name } = this.lock;
    this.log.warn('Lost a lock, so others may take it', { lock: name });
    this.lost.abort(new Error(`The lock "${name}" was lost.`));
  }
}
