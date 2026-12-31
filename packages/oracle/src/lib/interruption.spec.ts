import { setTimeout as sleep } from 'node:timers/promises';

import {
  createApplication,
  currentSignal,
  interruptible,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  uninterruptible,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import oracledb from 'oracledb';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { TestSchemas } from '../../test-schemas.js';
import { Database, provideDatabase, sql } from '../index.js';
import { loginOf } from './config.js';
import { inTurn } from './interruption.js';

const schemas = new TestSchemas();
const left = new Error('The client left.');
let url: string;

beforeAll(async () => {
  url = await schemas.create();
});

afterAll(() => schemas.drop());

interface Started {
  readonly db: Database;
  readonly logs: LogRecord[];
  readonly metrics: () => Promise<string>;
}

async function started(oracle: object = {}): Promise<Started> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ oracle: { url, slowQuery: '1h', ...oracle } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return {
    db: app.injector.get(Database),
    logs,
    metrics: async () => app.injector.get(MetricsRegistry).render(),
  };
}

async function table(db: Database): Promise<ReturnType<typeof sql>> {
  const name = sql.identifier(`interruption_${randomHex(6)}`);
  await db.query(sql`create table ${name} (id number(9))`);
  return name;
}

const slow = (db: Database): Promise<unknown> =>
  db.query(
    sql`select count(*) from all_objects a, all_objects b, all_objects c`,
  );

const session = (db: Database): Promise<unknown> =>
  db.value(sql`select sys_context('userenv', 'sessionid') from dual`);

async function interrupted(
  work: () => Promise<unknown>,
  after = 50,
): Promise<{ outcome: unknown; tookMs: number }> {
  const client = new AbortController();
  const running = interruptible(client.signal, work).catch(
    (error: unknown) => error,
  );
  await sleep(after);
  const startedAt = performance.now();
  client.abort(left);
  const outcome = await running;
  return { outcome, tookMs: performance.now() - startedAt };
}

describe('queries inside interruptible()', () => {
  it('end on the server, and give their connection back', async () => {
    const { db, logs, metrics } = await started({ max: 1 });
    const before = await session(db);
    const { outcome, tookMs } = await interrupted(() => slow(db));
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(500);
    expect(await session(db)).toBe(before);
    expect(await metrics()).toMatch(
      /db_query_duration_seconds_count\{.*outcome="interrupted"\} 1/,
    );
    expect(logs.filter(({ level }) => level === 'warn')).toEqual([]);
  });

  it('do not start once the signal has aborted', async () => {
    const { db } = await started();
    const items = await table(db);
    const { outcome } = await interrupted(async () => {
      await sleep(100);
      return db.query(sql`insert into ${items} values (1)`);
    });
    expect(outcome).toBe(left);
    expect(await db.many(sql`select * from ${items}`)).toEqual([]);
  });

  it('stop waiting for a connection, which others get later', async () => {
    const { db } = await started({ max: 1 });
    const free = Promise.withResolvers<undefined>();
    const holding = db.transaction(async () => free.promise);
    const { outcome, tookMs } = await interrupted(() =>
      db.query(sql`select 1`),
    );
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(500);
    free.resolve(undefined);
    await holding;
    expect(await db.value(sql`select 1`)).toBe(1);
  });

  it('do not keep their caller while they wait for a lock', async () => {
    const { db } = await started({ max: 2 });
    const items = await table(db);
    await db.query(sql`insert into ${items} values (1)`);
    const free = Promise.withResolvers<undefined>();
    const holding = db.transaction(async () => {
      await db.query(sql`update ${items} set id = 2`);
      await free.promise;
    });
    const { outcome, tookMs } = await interrupted(
      () => db.query(sql`update ${items} set id = 3`),
      300,
    );
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(500);
    free.resolve(undefined);
    await holding;
    expect(
      await Promise.all([
        db.value(sql`select id from ${items}`),
        db.value(sql`select id from ${items}`),
      ]),
    ).toEqual([2, 2]);
  });

  it('keep an error of their own', async () => {
    const { db } = await started();
    const { signal } = new AbortController();
    await expect(
      interruptible(signal, () => db.query(sql`select 1 / 0 from dual`)),
    ).rejects.toThrow('ORA-01476');
  });

  it('write nothing when interrupted, and everything otherwise', async () => {
    const { db } = await started({ max: 1 });
    const items = await table(db);
    const wrong: string[] = [];
    const counted = { rejected: 0, fulfilled: 0 };
    for (
      let run = 0;
      run < 100 || counted.rejected < 10 || counted.fulfilled < 10;
      run += 1
    ) {
      const signal = AbortSignal.timeout(1 + (run % 12));
      const [{ status }] = await Promise.allSettled([
        interruptible(signal, () =>
          db.query(
            sql`insert into ${items} select ${run} from dual connect by level <= 2000`,
          ),
        ),
      ]);
      counted[status] += 1;
      const rows = await db.value<number>(
        sql`select count(*) from ${items} where id = ${run}`,
      );
      if (rows !== (status === 'fulfilled' ? 2000 : 0)) {
        wrong.push(`${status}, with ${rows} rows`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('never end the query that has the connection next', async () => {
    const { db } = await started({ max: 1 });
    const others = new Set<string>();
    let ended = 0;
    for (let run = 0; run < 250 || ended < 20; run += 1) {
      const signal = AbortSignal.timeout(1 + (run % 6));
      const [first, next] = await Promise.allSettled([
        interruptible(signal, () =>
          db.query(sql`select count(*) from dual connect by level <= 5000`),
        ),
        db.query(sql`select count(*) from dual connect by level <= 500`),
      ]);
      ended += first.status === 'rejected' ? 1 : 0;
      others.add(next.status);
    }
    expect([...others]).toEqual(['fulfilled']);
  });

  it('end together, without a warning about their number', async () => {
    const { db } = await started({ max: 4 });
    const warned = vi.fn();
    process.on('warning', warned);
    onTestFinished(() => void process.off('warning', warned));
    const { outcome } = await interrupted(async () => {
      const all = Array.from({ length: 30 }, () => slow(db));
      const settled = await Promise.allSettled(all);
      return settled.filter((one) => one.status === 'rejected');
    });
    expect(outcome).toEqual(
      Array.from({ length: 30 }, () => ({ status: 'rejected', reason: left })),
    );
    expect(warned).not.toHaveBeenCalled();
    expect(await db.value(sql`select 1`)).toBe(1);
  });

  it('end while streaming rows', async () => {
    const { db } = await started({ max: 1 });
    const client = new AbortController();
    const rows = db.stream(
      sql`select level as n from dual connect by level <= 5000000`,
      { batch: 100 },
    );
    const seen: unknown[] = [];
    const reading = interruptible(client.signal, async () => {
      for await (const row of rows) {
        seen.push(row);
        if (seen.length === 150) {
          setTimeout(() => {
            client.abort(left);
          }, 20);
        }
      }
    });
    await expect(reading).rejects.toBe(left);
    expect(await db.value(sql`select 1`)).toBe(1);
  });

  it('do not leave a late interruption to the next one', async () => {
    const connection = await oracledb.getConnection(loginOf(url));
    onTestFinished(() => connection.close());
    const { outcome } = await interrupted(() =>
      inTurn(connection, async () => {
        await connection.execute('select 1 from dual');
        await sleep(100);
      }),
    );
    expect(outcome).toBe(left);
    const { rows } = await inTurn(connection, () =>
      connection.execute('select 2 from dual'),
    );
    expect(rows).toEqual([[2]]);
  });
});

describe('transactions inside interruptible()', () => {
  it('roll back when a query was interrupted', async () => {
    const { db, logs } = await started({ max: 1 });
    const items = await table(db);
    const { outcome } = await interrupted(() =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        await Promise.all([slow(db), slow(db)]);
      }),
    );
    expect(outcome).toBe(left);
    expect(await db.many(sql`select * from ${items}`)).toEqual([]);
    expect(logs.filter(({ level }) => level === 'warn')).toEqual([]);
  });

  it('commit once their work is done, and run afterCommit()', async () => {
    const { db } = await started();
    const items = await table(db);
    const client = new AbortController();
    const signals: unknown[] = [];
    await interruptible(client.signal, () =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        await db.afterCommit(async () => {
          signals.push(currentSignal());
          await db.query(sql`insert into ${items} values (2)`);
        });
        client.abort(left);
      }),
    );
    expect(signals).toEqual([undefined]);
    expect(await db.many(sql`select * from ${items}`)).toHaveLength(2);
  });

  it('go on when only a nested one was interrupted', async () => {
    const { db } = await started({ max: 1 });
    const items = await table(db);
    const { signal } = new AbortController();
    await interruptible(signal, () =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        const { outcome } = await interrupted(() =>
          db.transaction(async () => {
            await db.query(sql`insert into ${items} values (2)`);
            await slow(db);
          }),
        );
        expect(outcome).toBe(left);
        await db.query(sql`insert into ${items} values (3)`);
      }),
    );
    expect(await db.many(sql`select id from ${items} order by id`)).toEqual([
      { id: 1 },
      { id: 3 },
    ]);
  });

  it('end only the query of the signal that aborted', async () => {
    const { db } = await started({ max: 1 });
    const counting = sql`select count(*) as n from dual connect by level <= 300000`;
    const outcomes = await db.transaction(async () => {
      const client = new AbortController();
      setTimeout(() => {
        client.abort(left);
      }, 20);
      return Promise.allSettled([
        db.one(counting),
        interruptible(client.signal, () => slow(db)),
        db.one(counting),
      ]);
    });
    expect(outcomes).toEqual([
      { status: 'fulfilled', value: { n: 300_000 } },
      { status: 'rejected', reason: left },
      { status: 'fulfilled', value: { n: 300_000 } },
    ]);
  });

  it('are not run again', async () => {
    const { db } = await started({ transactionRetries: 5 });
    const client = new AbortController();
    const work = vi.fn(async () => {
      client.abort(left);
      await Promise.reject(new Error('ORA-00060: deadlock detected'));
    });
    await expect(
      interruptible(client.signal, () => db.transaction(work)),
    ).rejects.toBe(left);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('leave queries in uninterruptible() alone', async () => {
    const { db } = await started();
    const items = await table(db);
    const { outcome } = await interrupted(async () => {
      await uninterruptible(() =>
        db.transaction(async () => {
          await db.query(sql`begin dbms_session.sleep(0.2); end;`);
          await db.query(sql`insert into ${items} values (1)`);
        }),
      );
      await db.query(sql`insert into ${items} values (2)`);
    });
    expect(outcome).toBe(left);
    expect(await db.many(sql`select id from ${items}`)).toEqual([{ id: 1 }]);
  });
});
