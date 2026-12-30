import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Logger } from '../logging/logger.js';
import {
  type ConnectOptions,
  connectWithRetries,
} from './connect-with-retries.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const log = { info: vi.fn(), warn: vi.fn() };

function options(more: Partial<ConnectOptions> = {}): ConnectOptions {
  return {
    to: 'the broker',
    attempts: 100,
    log: log as unknown as Logger,
    ...more,
  };
}

const refused = (): Promise<never> => Promise.reject(new Error('refused'));

it('tries again until it is connected, and logs what it learned', async () => {
  const connect = vi.fn().mockRejectedValueOnce(new Error('refused'));
  connect.mockResolvedValue({ version: '19c' });
  const connected = connectWithRetries(connect, options());
  await vi.advanceTimersByTimeAsync(200);
  await connected;

  expect(log.info).toHaveBeenCalledWith('Connected', {
    attempt: 2,
    version: '19c',
  });
});

it('gives up after the last attempt, or at once after a final error', async () => {
  await expect(
    connectWithRetries(refused, options({ attempts: 1 })),
  ).rejects.toThrow('Could not connect to the broker.');
  await expect(
    connectWithRetries(refused, options({ isFinal: () => true })),
  ).rejects.toThrow('refused');
});

it.each([
  ['between two attempts', refused],
  ['during an attempt', () => new Promise<never>(() => undefined)],
])('ends when the signal aborts %s', async (_when, work) => {
  const connect = vi.fn(work);
  const stopping = new AbortController();
  const connected = connectWithRetries(
    connect,
    options({ signal: stopping.signal }),
  );
  await vi.advanceTimersByTimeAsync(100);
  const reason = new Error('stopped');
  stopping.abort(reason);

  await expect(connected).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
