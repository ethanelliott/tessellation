import { expect, it, vi } from 'vitest';

import { waitForMigrationLock } from './migration-lock.js';

const log = { info: vi.fn(), warn: vi.fn() };
const options = { log, lockTimeout: 60_000, timedOut: 'It took too long.' };

it('tries until it has the lock, and says once that it waits', async () => {
  const tryLock = vi.fn().mockResolvedValue(true);
  tryLock.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  await waitForMigrationLock(tryLock, options);

  expect(tryLock).toHaveBeenCalledTimes(3);
  expect(log.info).toHaveBeenCalledOnce();
});

it('gives up after the timeout', async () => {
  await expect(
    waitForMigrationLock(() => Promise.resolve(false), {
      ...options,
      lockTimeout: 10,
    }),
  ).rejects.toThrow('It took too long.');
});

it('ends when the signal aborts, and does not begin after it', async () => {
  const tryLock = vi.fn().mockResolvedValue(false);
  const stopping = new AbortController();
  const { signal } = stopping;
  const waiting = waitForMigrationLock(tryLock, { ...options, signal });

  const reason = new Error('stopped');
  setTimeout(() => {
    stopping.abort(reason);
  }, 20);

  await expect(waiting).rejects.toMatchObject({ cause: reason });
  await expect(
    waitForMigrationLock(tryLock, { ...options, signal }),
  ).rejects.toBe(reason);
  expect(tryLock).toHaveBeenCalledOnce();
});
