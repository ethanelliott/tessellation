import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  type Application,
  createApplication,
} from '../application/application.js';
import { provideConfigValues } from '../config/config-options.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { provideLeaderTask } from './leader-task.js';
import {
  type LockBackend,
  provideLockBackend,
  provideLocks,
} from './lock-backend.js';
import { Locks, LockTimeoutError } from './locks.js';

async function started(
  locks: Record<string, unknown> = {},
  ...providers: Provider[]
): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({ locks, logging: { level: 'silent' } }),
      provideLocks(),
      ...providers,
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return app;
}

const locksOf = async (...args: Parameters<typeof started>): Promise<Locks> =>
  (await started(...args)).injector.get(Locks);

class SharedBackend implements LockBackend {
  readonly holders = new Map<string, string>();
  failing = false;

  acquire(name: string, { holder }: { holder: string }): Promise<boolean> {
    const free = !this.holders.has(name);
    if (free) {
      this.holders.set(name, holder);
    }
    return Promise.resolve(free);
  }
  renew(name: string, { holder }: { holder: string }): Promise<boolean> {
    return this.failing
      ? Promise.reject(new Error('The store is down.'))
      : Promise.resolve(this.holders.get(name) === holder);
  }
  release(name: string, holder: string): Promise<void> {
    if (this.holders.get(name) === holder) {
      this.holders.delete(name);
    }
    return Promise.resolve();
  }
}

const sharing = (backend: LockBackend): Provider =>
  provideLockBackend('shared', () => backend);

afterEach(() => vi.useRealTimers());

describe('Locks', () => {
  it('runs work for one caller at a time, and other names beside it', async () => {
    const locks = await locksOf();
    let running = 0;
    let most = 0;
    const work = async (): Promise<number> => {
      running += 1;
      most = Math.max(most, running);
      await sleep(2);
      running -= 1;
      return running;
    };
    await Promise.all(Array.from({ length: 8 }, () => locks.run('a', work)));
    expect(most).toBe(1);

    await locks.run('a', () => locks.run('b', work));
  });

  it('gives the lock up when the work fails', async () => {
    const locks = await locksOf();
    await expect(
      locks.run('a', () => Promise.reject(new Error('no'))),
    ).rejects.toThrow('no');
    expect(await locks.run('a', () => 1, { wait: 0 })).toBe(1);
  });

  it('stops waiting after wait, or when the signal aborts', async () => {
    const locks = await locksOf();
    await locks.run('a', async () => {
      await expect(
        locks.run('a', () => 1, { wait: '20ms' }),
      ).rejects.toBeInstanceOf(LockTimeoutError);
      const signal = AbortSignal.timeout(20);
      await expect(locks.run('a', () => 1, { signal })).rejects.toThrow();
      expect(signal.aborted).toBe(true);
      expect(await locks.tryRun('a', () => 1)).toBeUndefined();
    });
    expect(await locks.tryRun('a', () => 1)).toBe(1);
  });

  it('aborts the signal of the work when the lock is lost', async () => {
    const backend = new SharedBackend();
    const locks = await locksOf(
      { backend: 'shared', ttl: '3s' },
      sharing(backend),
    );
    vi.useFakeTimers();
    await locks.run('a', async (signal) => {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signal.aborted).toBe(false);
      backend.holders.set('a', 'someone else');
      await vi.advanceTimersByTimeAsync(1000);
      expect(signal.reason).toEqual(new Error('The lock "a" was lost.'));
    });
    expect(backend.holders.get('a')).toBe('someone else');
  });

  it('survives a store that is down for less than the ttl', async () => {
    const backend = new SharedBackend();
    const locks = await locksOf(
      { backend: 'shared', ttl: '3s' },
      sharing(backend),
    );
    vi.useFakeTimers();
    await locks.run('a', async (signal) => {
      backend.failing = true;
      await vi.advanceTimersByTimeAsync(1500);
      backend.failing = false;
      await vi.advanceTimersByTimeAsync(5000);
      expect(signal.aborted).toBe(false);
      backend.failing = true;
      await vi.advanceTimersByTimeAsync(3000);
      expect(signal.aborted).toBe(true);
    });
  });

  it('refuses a backend that is not provided, and a short ttl', async () => {
    const app = await started({ backend: 'redis' });
    expect(() => app.injector.get(Locks)).toThrow(
      'locks.backend is "redis", which is not provided',
    );
    const short = await started({ ttl: '10ms' });
    expect(() => short.injector.get(Locks)).toThrow('at least 1s');
  });
});

describe('provideLeaderTask()', () => {
  it('runs on one instance, and moves when that one stops', async () => {
    const backend = new SharedBackend();
    const leading: string[] = [];
    const instance = (name: string): Promise<Application> =>
      started(
        { backend: 'shared' },
        sharing(backend),
        provideLeaderTask({
          name: 'feed',
          retry: '10ms',
          run: async ({ signal }) => {
            inject(Locks);
            leading.push(name);
            await new Promise((resolve) => {
              signal.addEventListener('abort', resolve);
            });
          },
        }),
      );
    const first = await instance('first');
    await vi.waitFor(() => expect(leading).toEqual(['first']));
    await instance('second');
    await sleep(40);
    expect(leading).toEqual(['first']);

    await first.stop();
    await vi.waitFor(() => expect(leading).toEqual(['first', 'second']));
  });

  it('runs again after a failure', async () => {
    let runs = 0;
    await started(
      {},
      provideLeaderTask({
        name: 'feed',
        retry: '5ms',
        run: () => {
          runs += 1;
          return Promise.reject(new Error('no'));
        },
      }),
    );
    await vi.waitFor(() => expect(runs).toBeGreaterThan(2));
  });
});
