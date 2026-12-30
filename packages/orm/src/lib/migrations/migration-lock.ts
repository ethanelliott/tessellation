import { setTimeout as sleep } from 'node:timers/promises';

import type { MigrationLog } from './migrator.js';

const BETWEEN_TRIES = 250;

/** How `migrate()` applies migrations. */
export interface MigrateOptions {
  /**
   * Stops waiting for another instance that is migrating. Once this one has
   * begun, it finishes.
   */
  signal?: AbortSignal | undefined;
}

export interface MigrationLockOptions extends MigrateOptions {
  readonly log: MigrationLog;
  readonly lockTimeout: number;
  readonly timedOut: string;
}

export async function waitForMigrationLock(
  tryLock: () => Promise<boolean>,
  { log, lockTimeout, timedOut, signal }: MigrationLockOptions,
): Promise<void> {
  const deadline = performance.now() + lockTimeout;
  signal?.throwIfAborted();
  if (await tryLock()) {
    return;
  }
  log.info('Waiting for another instance to finish migrating');
  do {
    if (performance.now() >= deadline) {
      throw new Error(timedOut);
    }
    await sleep(BETWEEN_TRIES, undefined, { signal });
  } while (!(await tryLock()));
}
