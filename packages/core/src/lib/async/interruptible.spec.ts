import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  type Application,
  Cache,
  concurrently,
  createApplication,
  currentSignal,
  defineThreadTask,
  defineTopic,
  FETCH,
  HttpClient,
  interruptible,
  Loader,
  Locks,
  provide,
  provideCache,
  provideConfigValues,
  provideLocks,
  type Provider,
  provideThreads,
  retry,
  runInInjectionContext,
  Threads,
  uninterruptible,
} from '../../index.js';
import { type LockBackend, provideLockBackend } from '../../integration.js';
import type { work as workTask } from '../threads/fixtures/work.task.js';

const left = new Error('The client left.');

function appWith(config: object, ...providers: Provider[]): Application {
  const app = createApplication({
    providers: [
      provideConfigValues({ logging: { level: 'silent' }, ...config }),
      ...providers,
    ],
  });
  onTestFinished(() => app.stop());
  return app;
}

async function interrupted(
  work: () => Promise<unknown>,
  underWay: () => boolean = () => true,
): Promise<unknown> {
  const client = new AbortController();
  const running = interruptible(client.signal, work).catch(
    (error: unknown) => error,
  );
  await expect.poll(underWay).toBe(true);
  client.abort(left);
  return running;
}

describe('interruptible()', () => {
  it('gives its signal to everything that the work calls', async () => {
    const { signal } = new AbortController();
    expect(currentSignal()).toBeUndefined();
    const seen = await interruptible(signal, async () => {
      await sleep(1);
      return currentSignal();
    });
    expect(seen).toBe(signal);
    expect(currentSignal()).toBeUndefined();
  });

  it('does not start work when the signal has aborted', async () => {
    const work = vi.fn();
    await expect(interruptible(AbortSignal.abort(left), work)).rejects.toBe(
      left,
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('rejects with what the work throws, also at once', async () => {
    const { signal } = new AbortController();
    const work = (): never => {
      throw left;
    };
    await expect(interruptible(signal, work)).rejects.toBe(left);
  });

  it('follows the signal around it as well as its own', async () => {
    for (const aborted of ['outer', 'inner', 'own'] as const) {
      const controllers = {
        outer: new AbortController(),
        inner: new AbortController(),
        own: new AbortController(),
      };
      const signal = await interruptible(controllers.outer.signal, () =>
        interruptible(controllers.inner.signal, () =>
          currentSignal(controllers.own.signal),
        ),
      );
      expect(signal.aborted).toBe(false);
      controllers[aborted].abort(left);
      expect(signal.reason).toBe(left);
    }
  });

  it('leaves uninterruptible() work alone', async () => {
    const saved = vi.fn();
    const outcome = await interrupted(async () => {
      await uninterruptible(async () => {
        expect(currentSignal()).toBeUndefined();
        await concurrently([1, 2, 3], { limit: 1 }, async (item) => {
          await sleep(10);
          saved(item);
        });
      });
      currentSignal()?.throwIfAborted();
    });
    expect(outcome).toBe(left);
    expect(saved).toHaveBeenCalledTimes(3);
  });
});

describe('what follows interruptible()', () => {
  it('ends the pause of retry()', async () => {
    const work = vi.fn(() => {
      throw new Error('down');
    });
    const outcome = await interrupted(
      () => retry(work, { delay: '1h' }),
      () => work.mock.calls.length === 1,
    );
    expect(outcome).toBe(left);
  });

  it('starts no more items of concurrently()', async () => {
    const started: number[] = [];
    const outcome = await interrupted(
      () =>
        concurrently([1, 2, 3], { limit: 1 }, async (item, { signal }) => {
          started.push(item);
          await once(signal, 'abort');
        }),
      () => started.length === 1,
    );
    expect(outcome).toBe(left);
    expect(started).toEqual([1]);
  });

  it('aborts the request of an HttpClient', async () => {
    const requests: AbortSignal[] = [];
    const app = appWith(
      {},
      provide(FETCH, {
        useValue: (_input, init) => {
          const signal = init?.signal ?? new AbortController().signal;
          requests.push(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(signal.reason as Error);
            });
          });
        },
      }),
    );
    const client = runInInjectionContext(
      app.injector,
      () => new HttpClient({ name: 'reports', baseUrl: 'https://example.com' }),
    );
    const outcome = await interrupted(
      () => client.get('/yearly'),
      () => requests.length === 1,
    );
    expect(outcome).toBe(left);
    expect(requests).toHaveLength(1);
  });

  it('gives up on a task that runs on another thread', async () => {
    const app = appWith({ threads: { max: 1 } }, provideThreads());
    const threads = app.injector.get(Threads);
    const spin = defineThreadTask<typeof workTask>(
      'work',
      new URL('../threads/fixtures/work.task.js', import.meta.url),
    );
    const outcome = await interrupted(() => threads.run(spin, { do: 'spin' }));
    expect(outcome).toBe(left);
    expect(await threads.run(spin, { do: 'wait', ms: 1 })).toBeGreaterThan(0);
  });

  it('ends watching a topic', async () => {
    const Readings = defineTopic<number>('interruptible-readings');
    const readings = appWith({}).injector.get(Readings);
    const outcome = await interrupted(
      async () => {
        for await (const reading of readings.watch()) {
          expect(reading).toBeUndefined();
        }
        return 'ended';
      },
      () => readings.subscriberCount === 1,
    );
    expect(outcome).toBe('ended');
  });
});

describe('Locks inside interruptible()', () => {
  const calls: { readonly name: string; readonly signal: unknown }[] = [];
  const record = (name: string): void => {
    calls.push({ name, signal: currentSignal() });
  };

  class Watched implements LockBackend {
    private holder: string | undefined;

    acquire(_name: string, { holder }: { holder: string }): Promise<boolean> {
      record('acquire');
      const free = this.holder === undefined;
      this.holder ??= holder;
      return Promise.resolve(free);
    }
    renew(): Promise<boolean> {
      record('renew');
      return Promise.resolve(true);
    }
    release(): Promise<void> {
      record('release');
      this.holder = undefined;
      return Promise.resolve();
    }
  }

  const locksOf = (): Locks =>
    appWith(
      { locks: { backend: 'watched', ttl: '1s' } },
      provideLocks(),
      provideLockBackend('watched', () => new Watched()),
    ).injector.get(Locks);

  it('stops waiting for one', async () => {
    const locks = locksOf();
    const free = Promise.withResolvers<undefined>();
    const held = locks.run('report', () => free.promise);
    const work = vi.fn();
    const outcome = await interrupted(() =>
      locks.run('report', work, { wait: '1h' }),
    );
    expect(outcome).toBe(left);
    expect(work).not.toHaveBeenCalled();
    free.resolve(undefined);
    await held;
  });

  it('tells the work, and still renews and releases', async () => {
    const locks = locksOf();
    for (const take of [locks.run.bind(locks), locks.tryRun.bind(locks)]) {
      calls.length = 0;
      const outcome = await interrupted(
        () =>
          take('report', (signal) => sleep(3_600_000, undefined, { signal })),
        () => calls.some(({ name }) => name === 'renew'),
      );
      expect(outcome).toMatchObject({ name: 'AbortError', cause: left });
      expect(await locks.tryRun('report', () => 'free')).toBe('free');
      expect(calls.every(({ signal }) => signal === undefined)).toBe(true);
    }
  });
});

describe('work that others share', () => {
  it('finishes a load of getOrSet() that one caller stopped waiting for', async () => {
    const cache = appWith({}, provideCache()).injector.get(Cache);
    const report = Promise.withResolvers<string>();
    const load = vi.fn(() => {
      expect(currentSignal()).toBeUndefined();
      return report.promise;
    });
    const others: Promise<string>[] = [];
    const outcome = await interrupted(() => {
      const first = cache.getOrSet('report', load);
      others.push(uninterruptible(() => cache.getOrSet('report', load)));
      return first;
    });
    expect(outcome).toBe(left);
    report.resolve('done');
    expect(await Promise.all(others)).toEqual(['done']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('finishes a batch of a Loader', async () => {
    const found = Promise.withResolvers<Map<number, string>>();
    const fetch = vi.fn(() => {
      expect(currentSignal()).toBeUndefined();
      return found.promise;
    });
    const users = new Loader<number, string>(fetch);
    const other: Promise<string | undefined>[] = [];
    const outcome = await interrupted(
      () => {
        const first = users.load(1);
        other.push(uninterruptible(() => users.load(2)));
        return first;
      },
      () => fetch.mock.calls.length === 1,
    );
    expect(outcome).toBe(left);
    found.resolve(new Map([[2, 'Ada']]));
    expect(await other[0]).toBe('Ada');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('creates services and delivers topics outside of it', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    class Pool {
      readonly signal = currentSignal();
    }
    const Orders = defineTopic<number>('interruptible-orders');
    const { injector } = appWith({});
    injector.get(Orders).subscribe(() => seen.push(currentSignal()));
    await interruptible(new AbortController().signal, () => {
      seen.push(injector.get(Pool).signal);
      injector.get(Orders).publish(1);
    });
    expect(seen).toEqual([undefined, undefined]);
  });
});
