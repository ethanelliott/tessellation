import { setTimeout as sleep } from 'node:timers/promises';

import {
  type Application,
  createApplication,
  defineJobEvent,
  defineQueue,
  type FinishedSpan,
  inject,
  type Json,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
  provideTracing,
  provideWorker,
  type Queue,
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
const schema = `steps_${randomHex(6)}`;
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

const Approved = defineJobEvent<{ by: string }>('approved');
const Pinged = defineJobEvent('pinged');

describe('steps', () => {
  it('goes on after the last finished step, and counts attempts from there', async () => {
    const ran: string[] = [];
    let failures = 0;
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: async ({ data, step }) => {
          const first = await step('first', () => {
            ran.push('first');
            return { at: new Date(0), data };
          });
          await step('nothing', () => undefined);
          const second = await step('second', async () => {
            ran.push('second');
            await sleep(1);
            if (failures < 2) {
              failures += 1;
              throw new Error('not yet');
            }
            return first.data * 10;
          });
          expect(first.at).toBe('1970-01-01T00:00:00.000Z');
          return second;
        },
      }),
    ]);
    const id = await numbers.add(4, { attempts: 2 });
    expect(await finished(numbers, id)).toMatchObject({
      state: 'failed',
      error: 'Error: not yet',
    });
    expect(await numbers.retry(id ?? '')).toBe(true);
    expect(await finished(numbers, id)).toMatchObject({
      state: 'done',
      result: 40,
    });
    expect(ran).toEqual(['first', 'second', 'second', 'second']);
    expect(await numbers.steps(id ?? '')).toEqual([
      {
        kind: 'step',
        name: 'first',
        value: { at: '1970-01-01T00:00:00.000Z', data: 4 },
        savedAt: expect.any(Date),
      },
      expect.objectContaining({ name: 'nothing', value: null }),
      expect.objectContaining({ name: 'second', value: 40 }),
    ]);
  });

  it('writes and records a step in one transaction', async () => {
    let failing = true;
    const { db, numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: ({ data, step }) =>
          step(
            'write',
            async () => {
              await inject(Database).query(
                sql`insert into entries (value) values (${data})`,
              );
              if (failing) {
                failing = false;
                throw new Error('halfway');
              }
              return data;
            },
            { transaction: true },
          ),
      }),
    ]);
    await db.query(sql`create table entries (value integer)`);
    await finished(numbers, await numbers.add(9));
    expect(await db.many(sql`select value from entries`)).toEqual([
      { value: 9 },
    ]);
  });

  it('sleeps without holding a worker', async () => {
    const order: string[] = [];
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: async (job) => {
          order.push(`start ${job.data}`);
          await job.sleep('nap', job.data);
          await job.sleep('until', new Date(Date.now() - 1));
          order.push(`end ${job.data}`);
          return job.attempt;
        },
      }),
    ]);
    const long = await numbers.add(300);
    const short = await numbers.add(0);
    expect(await finished(numbers, short)).toMatchObject({ result: 1 });
    expect((await numbers.get(long ?? ''))?.state).toBe('delayed');
    expect(await finished(numbers, long)).toMatchObject({ result: 1 });
    expect(order).toEqual([
      'start 300',
      'start 0',
      'end 0',
      'start 300',
      'end 300',
    ]);
  });

  it('waits for events, whether they come before or after', async () => {
    const Orders = defineQueue<number, string[]>('orders');
    const { app, db } = await start([
      provideWorker({
        queue: Orders,
        run: async ({ waitFor }) => {
          const first = await waitFor(Approved);
          const second = await waitFor(Approved, { timeout: '1h' });
          await waitFor(Pinged);
          return [first.by, second?.by ?? 'nobody'];
        },
      }),
    ]);
    const orders = app.injector.get(Orders);
    const id = (await orders.add(1, { key: 'order' })) ?? '';
    await vi.waitFor(async () => {
      expect((await orders.get(id))?.state).toBe('delayed');
    });
    await expect(
      db.transaction(async () => {
        await orders.emit(id, Approved, { by: 'undone' });
        throw new Error('undone');
      }),
    ).rejects.toThrow('undone');
    expect(await orders.emit({ key: 'order' }, Pinged)).toBe(true);
    expect(await orders.emit({ key: 'order' }, Approved, { by: 'a' })).toBe(
      true,
    );
    expect(await orders.emit(id, Approved, { by: 'b' })).toBe(true);
    await vi.waitFor(async () => {
      expect(await orders.get(id)).toMatchObject({
        state: 'done',
        result: ['a', 'b'],
      });
    });
    expect(await orders.emit(id, Pinged)).toBe(false);
    expect(await orders.emit('nonsense', Pinged)).toBe(false);
    expect(await orders.emit({ key: 'order' }, Pinged)).toBe(false);
  });

  it('gives up waiting after the timeout, for good', async () => {
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: async (job) => {
          const early = await job.waitFor(Approved, { timeout: 30 });
          const late = await job.waitFor(Approved);
          await job.sleep('replay', 1);
          return early === undefined && late.by === 'late' ? 1 : 0;
        },
      }),
    ]);
    const id = (await numbers.add(1)) ?? '';
    await vi.waitFor(async () => {
      const waits = await numbers.steps(id);
      expect(waits.filter(({ kind }) => kind === 'wait')).toHaveLength(2);
    });
    await numbers.emit(id, Approved, { by: 'late' });
    expect(await finished(numbers, id)).toMatchObject({ result: 1 });
  });

  it('runs steps side by side, and suspends once none is running', async () => {
    let slow = 0;
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        run: async (job) => {
          const [, ...values] = await Promise.all([
            job.sleep('short', 20),
            ...[1, 2].map((value) =>
              job.step('double', async () => {
                slow += 1;
                await sleep(100);
                return value * 2;
              }),
            ),
          ]);
          return Number(values.join(''));
        },
      }),
    ]);
    expect(await finished(numbers, await numbers.add(1))).toMatchObject({
      result: 24,
    });
    expect(slow).toBe(2);
  });

  it('cancels jobs, running or not', async () => {
    let reason: unknown;
    const { numbers } = await start(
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
    const [id = '', later = ''] = await numbers.addMany([
      { data: 1 },
      { data: 2, delay: '1h', key: 'later' },
    ]);
    await vi.waitFor(async () => {
      expect((await numbers.get(id))?.state).toBe('active');
    });
    expect(await numbers.cancel(id)).toBe(true);
    expect(await numbers.cancel({ key: 'later' })).toBe(true);
    expect(await numbers.cancel(id)).toBe(false);
    expect(await numbers.cancel('nonsense')).toBe(false);
    expect(await numbers.steps('nonsense')).toEqual([]);
    await vi.waitFor(() => {
      expect(reason).toBeDefined();
    });
    for (const cancelled of [id, later]) {
      expect(await numbers.get(cancelled)).toMatchObject({
        state: 'failed',
        error: 'Cancelled.',
      });
    }
  });

  it('refuses steps in a job that is one transaction', async () => {
    const { numbers } = await start([
      provideWorker({
        queue: Numbers,
        transaction: true,
        run: ({ step }) => step('one', () => 1),
      }),
    ]);
    const id = await numbers.add(1, { attempts: 1 });
    expect((await finished(numbers, id)).state).toBe('failed');
    expect((await numbers.get(id ?? ''))?.error).toContain(
      'transaction: true cannot take steps',
    );
  });
});
