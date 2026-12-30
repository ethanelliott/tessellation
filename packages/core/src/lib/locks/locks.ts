import { randomUUID } from 'node:crypto';

import { currentSignal, uninterruptible } from '../async/interruptible.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { Logger } from '../logging/logger.js';
import { pause } from '../util/timing.js';
import { type HeldLock, Lease } from './lease.js';
import { createLockBackend, LocksConfig } from './lock-backend.js';

const FIRST_PAUSE_MS = 10;
const LONGEST_PAUSE_MS = 250;
const SHORTEST_TTL_MS = 1000;

/** Someone else held the lock for all of the time `Locks.run()` waited. */
export class LockTimeoutError extends Error {
  override readonly name = 'LockTimeoutError';

  constructor(
    readonly lock: string,
    waitedMs: number,
  ) {
    super(`The lock "${lock}" was still held after ${waitedMs} ms.`);
  }
}

/** What to do while holding a lock. `signal` aborts if the lock is lost. */
export type LockedWork<T> = (signal: AbortSignal) => Promise<T> | T;

/** Options of `Locks.run()`. */
export interface LockOptions {
  /** How long to wait for the lock. Defaults to `locks.wait`. */
  wait?: Duration;
  /** Stops waiting, and aborts the signal that the work gets. */
  signal?: AbortSignal;
}

/**
 * Runs work that only one caller at a time may do, over every instance when
 * `locks.backend` is a shared one. Needs `provideLocks()`.
 *
 * ```ts
 * await inject(Locks).run(`account:${id}`, async (signal) => {
 *   await payments.charge(id, { signal });
 * });
 * ```
 */
export class Locks {
  private readonly backend = createLockBackend();
  private readonly settings = inject(LocksConfig);
  private readonly log = inject(Logger).child('locks');

  constructor() {
    if (this.settings.ttl < SHORTEST_TTL_MS) {
      throw new Error('locks.ttl has to be at least 1s.');
    }
  }

  /**
   * Waits for the lock `name`, runs `work` and gives the lock up. Throws a
   * `LockTimeoutError` when the wait is over. A lock is not reentrant: taking
   * it again inside `work` waits for itself.
   */
  async run<T>(
    name: string,
    work: LockedWork<T>,
    { wait = this.settings.wait, signal: own }: LockOptions = {},
  ): Promise<T> {
    const signal = currentSignal(own);
    const waitMs = toMilliseconds(wait, 'Locks.run() wait');
    const deadline = performance.now() + waitMs;
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const lock = await this.acquire(name);
      if (lock !== undefined) {
        return this.hold(lock, work, signal);
      }
      const left = deadline - performance.now();
      if (left <= 0) {
        throw new LockTimeoutError(name, waitMs);
      }
      await pause(Math.min(pauseAfter(attempt), left), signal);
    }
  }

  /** Runs `work` if the lock `name` is free, and resolves undefined at once if it isn't. */
  async tryRun<T>(name: string, work: LockedWork<T>): Promise<T | undefined> {
    const lock = await this.acquire(name);
    return lock === undefined
      ? undefined
      : this.hold(lock, work, currentSignal());
  }

  private async acquire(name: string): Promise<HeldLock | undefined> {
    const lock = { name, holder: randomUUID(), ttlMs: this.settings.ttl };
    const acquired = await uninterruptible(() =>
      this.backend.acquire(name, lock),
    );
    return acquired ? lock : undefined;
  }

  private async hold<T>(
    lock: HeldLock,
    work: LockedWork<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const lease = uninterruptible(
      () => new Lease(lock, this.backend, this.log),
    );
    try {
      return await work(
        signal === undefined
          ? lease.signal
          : AbortSignal.any([signal, lease.signal]),
      );
    } finally {
      await uninterruptible(() => lease.end());
    }
  }
}

dependsOn(Locks, LocksConfig);

function pauseAfter(attempt: number): number {
  const longest = Math.min(FIRST_PAUSE_MS * 2 ** attempt, LONGEST_PAUSE_MS);
  return longest / 2 + (Math.random() * longest) / 2;
}
