import { inject, Logger } from '@tessellation/core';

import type { IdempotencyStore } from './idempotency.js';

const RENEWALS_PER_TIMEOUT = 3;
const LONGEST_INTERVAL = 2 ** 31 - 1;

interface RunningRequest {
  readonly key: string;
  readonly fingerprint: string;
  readonly lockTimeout: number;
}

export function holdKey(
  store: IdempotencyStore,
  { key, fingerprint, lockTimeout }: RunningRequest,
): () => Promise<void> {
  const log = inject(Logger).child('http');
  let renewing = Promise.resolve();
  let busy = false;
  const renew = async (): Promise<void> => {
    try {
      await store.complete(key, { state: 'running', fingerprint }, lockTimeout);
    } catch (error) {
      log.warn('Could not keep the idempotency key of a running request', {
        err: error,
      });
    }
    busy = false;
  };
  const timer = setInterval(
    () => {
      if (!busy) {
        busy = true;
        renewing = renew();
      }
    },
    Math.min(lockTimeout / RENEWALS_PER_TIMEOUT, LONGEST_INTERVAL),
  );
  timer.unref();
  return async () => {
    clearInterval(timer);
    await renewing;
  };
}
