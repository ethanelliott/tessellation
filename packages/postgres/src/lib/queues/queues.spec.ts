import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  defineQueue,
  type FinishedSpan,
  inject,
  type JobOptions,
  type Json,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  type Provider,
  provideTracing,
  provideWorker,
  type Queue,
  type QueueDefinition,
  runInInjectionContext,
  UnrecoverableError,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  inject as provided,
  vi,
} from 'vitest';

import { Database, provideDatabase, provideQueues, sql } from '../../index.js';

const server = provided('postgresUrl');
const schema = `queues_${randomHex(6)}`;
const url = `${server}?options=${encodeURIComponent(`-c search_path=${schema}`)}`;
const admin = new pg.Client(server);
const apps: Application[] = [];
const Numbers = defineQueue<number, number>('numbers', { backoff: 20 });

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create schema ${schema}`);
});

beforeEach(async () => {
  await admin.query(
    `drop table if exists ${schema}.tessellation_job_steps, ${schema}.tessellation_job_waits, ${schema}.tessellation_jobs`,
  );
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

afterAll(async () => {
  await admin.query(`drop schema ${schema} cascade`);
  await admin.end();
});

interface Started {
  app: Application;
  db: Database;
  numbers: Queue<number, number>;
  logs: LogRecord[];
  spans: FinishedSpan[];
}

async function start(
  providers: Provider[] = [],
  queues: Record<string, unknown> = {},
): Promise<Started> {
  const logs: LogRecord[] = [];
  const spans: FinishedSpan[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        postgres: { url },
        queues: { pollInterval: '1m', ...queues },
        logging: { level: 'debug' },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      provideDatabase(),
      provideQueues(),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return {
    app,
    db: app.injector.get(Database),
    numbers: app.injector.get(Numbers),
    logs,
    spans,
  };
}

async function finished<D, R>(
  queue: Queue<D, R>,
  id: string | undefined,
): Promise<{ state: string; result: Json<R> | null; attempt: number }> {
  return vi.waitFor(
    async () => {
      const job = await queue.get(id ?? '');
      expect(job?.state).toMatch(/done|failed/);
      if (job === undefined) {
        throw new Error('The job is gone.');
      }
      return job;
    },
    { timeout: 5000 },
  );
}

const outside = AsyncLocalStorage.snapshot();

const double = provideWorker({ queue: Numbers, run: ({ data }) => data * 2 });

function counting(
  queue: QueueDefinition<number, number>,
  options: { concurrency?: number } = {},
): { seen: number[]; worker: Provider } {
  const seen: number[] = [];
  const worker = provideWorker({
    queue,
    run: ({ data }) => {
      seen.push(data);
      return data;
    },
    ...options,
  });
  return { seen, worker };
}

describe('queues', () => {
  it('runs a job on another instance, in the injection context, and keeps its result', async () => {
    const worker = provideWorker({
      queue: Numbers,
      run: async ({ data, attempt }) => {
        await inject(Database).query(sql`select 1`);
        return data * 2 + attempt;
      },
    });
    const [adding, working] = [await start(), await start([worker])];
    const id = await adding.numbers.add(20);
    expect(await finished(adding.numbers, id)).toMatchObject({
      state: 'done',
      data: 20,
      result: 41,
      attempt: 1,
      attempts: 5,
      error: null,
      createdAt: expect.any(Date),
      finishedAt: expect.any(Date),
    });
    await vi.waitFor(() => {
      const added = adding.spans.find(
        ({ name }) => name === 'queue add numbers',
      );
      const process = working.spans.find(
        ({ name }) => name === 'queue process numbers',
      );
      const inside = working.spans.find(({ name }) => name === 'db SELECT');
      expect(process?.traceId).toBe(added?.traceId);
      expect(process?.traceId).toBeDefined();
      expect(inside?.parentSpanId).toBe(process?.spanId);
      expect(
        working.logs.find(({ message }) => message === 'Job finished')?.fields,
      ).toMatchObject({ queue: 'numbers', jobId: id, attempt: 1 });
    });
    expect(await working.app.injector.get(MetricsRegistry).render()).toContain(
      'queue_job_duration_seconds_count{queue="numbers",outcome="success"} 1',
    );
  });

  it('adds jobs with the transaction, or not at all', async () => {
    const { seen, worker } = counting(Numbers);
    const { db, numbers } = await start([worker]);
    await expect(
      db.transaction(async () => {
        await numbers.add(1);
        throw new Error('undone');
      }),
    ).rejects.toThrow('undone');
    await db.transaction(async () => {
      await numbers.add(2);
      await sleep(50);
      expect(seen).toEqual([]);
    });
    await vi.waitFor(() => {
      expect(seen).toEqual([2]);
    });
  });

  it('runs each job once across instances, by priority and then in order', async () => {
    const adding = await start();
    const jobs = Array.from({ length: 300 }, (_, data) => ({ data }));
    expect(await adding.numbers.addMany(jobs)).toHaveLength(300);
    expect(await adding.numbers.addMany([])).toEqual([]);
    await adding.numbers.add(-1, { priority: 5 });

    const alone = counting(Numbers);
    const first = await start([alone.worker]);
    await vi.waitFor(() => {
      expect(alone.seen.length).toBeGreaterThan(5);
    });
    await first.app.stop();
    expect(alone.seen).toEqual([
      -1,
      ...jobs.slice(0, alone.seen.length - 1).map(({ data }) => data),
    ]);

    const [two, three] = [
      counting(Numbers, { concurrency: 5 }),
      counting(Numbers, { concurrency: 5 }),
    ];
    await Promise.all([start([two.worker]), start([three.worker])]);
    await vi.waitFor(
      async () => {
        expect(await adding.numbers.counts()).toEqual({
          waiting: 0,
          ready: 0,
          delayed: 0,
          active: 0,
          done: 301,
          failed: 0,
        });
      },
      { timeout: 10_000 },
    );
    const all = [...alone.seen, ...two.seen, ...three.seen];
    expect(all).toHaveLength(301);
    expect(new Set(all).size).toBe(301);
  });

  it('tries again after a pause, then keeps the failure to retry by hand', async () => {
    let broken = true;
    const { numbers, logs } = await start([
      provideWorker({
        queue: Numbers,
        run: ({ data, attempt }) => {
          if (broken) {
            throw new Error(`no ${attempt}`);
          }
          return data;
        },
      }),
    ]);
    const id = await numbers.add(7, { attempts: 3 });
    const failure = await finished(numbers, id);
    expect(failure).toMatchObject({
      state: 'failed',
      attempt: 3,
      error: 'Error: no 3',
    });
    expect(await numbers.failed()).toEqual([failure]);
    expect(
      logs.filter(({ message }) => message.startsWith('Job failed')),
    ).toMatchObject([{ level: 'warn' }, { level: 'warn' }, { level: 'error' }]);

    broken = false;
    expect(await numbers.retry(id ?? '')).toBe(true);
    expect(await finished(numbers, id)).toMatchObject({
      state: 'done',
      attempt: 1,
      error: null,
    });
    expect(await numbers.retry(id ?? '')).toBe(false);
    expect(await numbers.retry('nonsense')).toBe(false);
  });

  it('does not retry an unrecoverable failure', async () => {
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: () => {
          throw new UnrecoverableError('never');
        },
      }),
    ]);
    const jobs = await Promise.all([numbers.add(1), numbers.add(2)]);
    for (const id of jobs) {
      expect(await finished(numbers, id)).toMatchObject({
        state: 'failed',
        attempt: 1,
        error: 'UnrecoverableError: never',
      });
    }
  });

  it('records an error whose message Postgres cannot store', async () => {
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: () => {
          throw new UnrecoverableError('Unknown name "a\0b"');
        },
      }),
    ]);
    const id = (await numbers.add(1, { attempts: 3 })) ?? '';
    expect(await finished(numbers, id)).toMatchObject({
      state: 'failed',
      attempt: 1,
      error: 'UnrecoverableError: Unknown name "a\uFFFDb"',
    });
  });

  it('runs delayed jobs when they are due, also while the queue is busy', async () => {
    const seen: number[] = [];
    const worker = provideWorker({
      queue: Numbers,
      run: async ({ data }) => {
        seen.push(data);
        await sleep(5);
        return data;
      },
    });
    const { numbers } = await start([worker], { pollInterval: 100 });
    await numbers.add(2, { runAt: new Date(Date.now() - 1000) });
    await vi.waitFor(() => expect(seen).toEqual([2]), { timeout: 5000 });

    const started = Date.now();
    await numbers.add(1, { delay: 150, priority: 1 });
    await numbers.addMany(Array.from({ length: 1000 }, () => ({ data: 0 })));
    await vi.waitFor(() => expect(seen).toContain(1), { timeout: 10_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(seen.length).toBeLessThan(1002);
  });

  it('keeps one unfinished job per key', async () => {
    const { numbers } = await start();
    const first = await numbers.add(1, { key: 'sync' });
    expect(first).toBeDefined();
    expect(await numbers.add(2, { key: 'sync' })).toBeUndefined();
    expect(await numbers.add(3, { key: 'other' })).toBeDefined();
    expect(await numbers.remove(first ?? '')).toBe(true);
    expect(await numbers.remove(first ?? '')).toBe(false);
    expect(await numbers.get(first ?? '')).toBeUndefined();
    expect(await numbers.add(4, { key: 'sync' })).toBeDefined();
  });

  it('retries only the latest failure of a key', async () => {
    const { db, numbers } = await start();
    const old = await numbers.add(1, { key: 'sync' });
    await db.query(sql`update tessellation_jobs set state = 'failed'`);
    const latest = await numbers.add(2, { key: 'sync' });
    const plain = await numbers.add(3);
    expect(await numbers.retry(old ?? '')).toBe(false);
    await db.query(sql`update tessellation_jobs set state = 'failed'`);

    expect(await numbers.retryFailed()).toBe(2);
    expect((await numbers.get(old ?? ''))?.state).toBe('failed');
    expect((await numbers.get(latest ?? ''))?.state).toBe('ready');
    expect((await numbers.get(plain ?? ''))?.state).toBe('ready');
  });

  it('marks a job done in the transaction that does its work', async () => {
    let failing = true;
    const { db, numbers } = await start([
      provideWorker({
        queue: Numbers,
        transaction: true,
        run: async ({ data }) => {
          await inject(Database).query(
            sql`insert into entries (value) values (${data})`,
          );
          if (failing) {
            failing = false;
            throw new Error('halfway');
          }
          return data;
        },
      }),
    ]);
    await db.query(sql`create table entries (value integer)`);
    const id = await numbers.add(9);
    expect(await finished(numbers, id)).toMatchObject({
      state: 'done',
      attempt: 2,
    });
    expect(await db.many(sql`select value from entries`)).toEqual([
      { value: 9 },
    ]);
  });

  it('gives a running job back when it stops', async () => {
    const running = Promise.withResolvers<undefined>();
    const stopping = await start([
      provideWorker({
        queue: Numbers,
        run: async ({ signal }) => {
          running.resolve(undefined);
          await sleep(10_000, undefined, { signal });
          return 0;
        },
      }),
    ]);
    const id = await stopping.numbers.add(4);
    await running.promise;
    await stopping.app.stop();
    const { numbers } = await start([double]);
    expect(await finished(numbers, id)).toMatchObject({
      result: 8,
      attempt: 1,
    });
  });

  it('aborts a job that takes too long', async () => {
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        timeout: 50,
        run: async ({ signal }) => {
          await sleep(10_000, undefined, { signal });
          return 0;
        },
      }),
    ]);
    const id = await numbers.add(4, { attempts: 1 });
    expect(await finished(numbers, id)).toMatchObject({ state: 'failed' });
  });

  it('takes jobs back from a worker that died, and keeps hold of its own', async () => {
    const { db, numbers, logs } = await start(
      [
        provideWorker({
          queue: Numbers,
          run: async ({ data }) => {
            await sleep(data);
            return data;
          },
          concurrency: 4,
        }),
      ],
      { lockDuration: '1s' },
    );
    const slow = await numbers.add(2500);
    await db.query(sql`
      insert into tessellation_jobs
        (queue, data, state, priority, attempt, max_attempts, backoff, run_at, worker, locked_until)
      values
        ('numbers', '1', 'active', 0, 1, 5, 0, now(), 'dead', now() - interval '1 s'),
        ('numbers', '2', 'active', 0, 5, 5, 0, now(), 'dead', now() - interval '1 s')`);
    await vi.waitFor(
      async () => {
        expect(await numbers.counts()).toMatchObject({ done: 1, failed: 1 });
      },
      { timeout: 3000 },
    );
    expect((await numbers.failed())[0]?.error).toBe(
      'The worker stopped responding.',
    );
    expect(await finished(numbers, slow)).toMatchObject({ attempt: 1 });
    expect(
      logs.filter(({ message }) => message.includes('stopped responding')),
    ).toHaveLength(2);
  });

  it('stops a job another worker took over', async () => {
    let reason: unknown;
    const { db, numbers } = await start(
      [
        provideWorker({
          queue: Numbers,
          run: async ({ signal }) => {
            await new Promise((resolve) => {
              signal.addEventListener('abort', resolve);
            });
            reason = signal.reason;
            return 1;
          },
        }),
      ],
      { lockDuration: '1s' },
    );
    const id = await numbers.add(1);
    await vi.waitFor(async () => {
      expect((await numbers.get(id ?? ''))?.state).toBe('active');
    });
    await db.query(
      sql`update tessellation_jobs set worker = 'other', locked_until = now() + interval '1 minute'`,
    );
    await vi.waitFor(() => {
      expect(reason).toMatchObject({
        message: expect.stringContaining('lost the job'),
      });
    });
    expect((await numbers.get(id ?? ''))?.state).toBe('active');
  });

  it('removes old jobs', async () => {
    const { db, numbers } = await start([double], {
      lockDuration: '1s',
      keepDone: '1h',
    });
    const [old, recent] = [await numbers.add(1), await numbers.add(2)];
    await finished(numbers, old);
    await finished(numbers, recent);
    await db.query(
      sql`update tessellation_jobs set finished_at = now() - interval '2 h' where id = ${old}`,
    );
    await vi.waitFor(async () => {
      expect(await numbers.get(old ?? '')).toBeUndefined();
    });
    expect(await numbers.get(recent ?? '')).toBeDefined();
  });

  it('polls without notifications, and runs no workers where they are off', async () => {
    const quiet = { notify: false, pollInterval: 50 };
    const idle = await start([double], { ...quiet, workers: false });
    const id = await idle.numbers.add(3);
    await sleep(150);
    expect((await idle.numbers.get(id ?? ''))?.state).toBe('ready');
    expect(await idle.app.injector.get(MetricsRegistry).render()).toContain(
      'queue_jobs{queue="numbers",state="ready"} 1',
    );

    await start([double], quiet);
    expect(await finished(idle.numbers, id)).toMatchObject({ result: 6 });
  });

  it.each([false, true])(
    'runs a job after others and gives it their results (transaction: %s)',
    async (transaction) => {
      const { db, numbers } = await start([
        provideWorker({
          queue: Numbers,
          transaction,
          concurrency: 5,
          run: async ({ data, results }) => {
            const earlier = await results();
            await sleep(data);
            return Number(`${data}${earlier.join('')}`);
          },
        }),
      ]);
      const [total, last] = await db.transaction(async () => {
        const parts = await numbers.addMany([
          { data: 40 },
          { data: 1 },
          { data: 20 },
        ]);
        const joined = await numbers.add(5, { after: parts });
        return [joined, await numbers.add(3, { after: joined ?? '' })];
      });
      expect(await finished(numbers, last)).toMatchObject({ result: 3540120 });
      const both = await numbers.add(7, { after: [last ?? '', total ?? ''] });
      expect(await finished(numbers, both)).toMatchObject({
        result: 73540120540120,
      });
    },
  );

  it('starts a waiting job when the other finished before its transaction', async () => {
    const { db, numbers } = await start([double]);
    const later = await db.transaction(async () => {
      const early = await outside(() => numbers.add(1, { delay: 100 }));
      const waiting = await numbers.add(2, { after: early ?? '' });
      await outside(() => finished(numbers, early));
      return waiting;
    });
    expect(await finished(numbers, later)).toMatchObject({ result: 4 });
  });

  it('holds the jobs after a failed one until it is retried or removed', async () => {
    let broken = true;
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: ({ data }) => {
          if (broken) {
            throw new UnrecoverableError('no');
          }
          return data;
        },
      }),
    ]);
    const after = async (id: string): Promise<string> =>
      (await numbers.add(3, { after: id })) ?? '';
    const [kept = '', dropped = ''] = await numbers.addMany([
      { data: 1 },
      { data: 2 },
    ]);
    const afterKept = await after(kept);
    const afterDropped = await after(dropped);
    const last = await after(afterDropped);
    await finished(numbers, kept);
    await finished(numbers, dropped);
    expect((await numbers.counts()).waiting).toBe(3);

    broken = false;
    await numbers.retry(kept);
    expect(await finished(numbers, afterKept)).toMatchObject({ state: 'done' });
    expect(await numbers.remove(dropped)).toBe(true);
    expect(await numbers.get(afterDropped)).toBeUndefined();
    expect(await numbers.get(last)).toBeUndefined();
    expect((await numbers.counts()).done).toBe(2);
  });

  it('starts waiting jobs without notifications, and keeps results until then', async () => {
    const { db, numbers } = await start([double], {
      notify: false,
      pollInterval: 50,
      lockDuration: '1s',
      keepDone: 0,
    });
    const first = await numbers.add(1);
    await finished(numbers, first);
    const held = await numbers.add(2, { delay: '1h' });
    const last = await numbers.add(3, { after: [first ?? '', held ?? ''] });
    await sleep(700);
    expect(await numbers.get(first ?? '')).toBeDefined();
    await db.query(
      sql`update tessellation_jobs set state = 'done' where id = ${held}`,
    );
    await vi.waitFor(async () => {
      expect((await numbers.counts()).waiting).toBe(0);
    });
    expect(last).toBeDefined();
  });

  it('starts on several instances at once', async () => {
    const started = await Promise.all([start(), start(), start()]);
    expect(await started[2].numbers.add(1)).toBeDefined();
  });

  it('refuses options that make no sense', async () => {
    const { app, numbers } = await start();
    const wrong: JobOptions[] = [
      { attempts: 0 },
      { priority: 0.5 },
      { delay: Number.POSITIVE_INFINITY },
      { delay: 5, runAt: new Date() },
      { after: 'nonsense' },
    ];
    for (const options of wrong) {
      await expect(numbers.add(1, options)).rejects.toThrow(TypeError);
    }
    expect(() => defineQueue('a b')).toThrow('Invalid queue name');
    expect(() =>
      provideWorker({ queue: Numbers, run: () => 1, concurrency: 0 }),
    ).toThrow('concurrency');
    await expect(start([], { lockDuration: 10 })).rejects.toThrow(
      'queues.lockDuration has to be at least 1s.',
    );
    expect(runInInjectionContext(app.injector, () => inject(Numbers))).toBe(
      numbers,
    );
  });
});
