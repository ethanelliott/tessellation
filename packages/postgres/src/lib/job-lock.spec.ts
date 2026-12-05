import { setTimeout as sleep } from 'node:timers/promises';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  type Application,
  createApplication,
  JOB_LOCK,
  type JobLock,
  provideConfigValues,
  provideJob,
  type Provider,
  Scheduler,
} from '@tessellation/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { Database, provideDatabase, provideJobLock, sql } from '../index.js';

// One PGlite connection, as in database.spec.ts. Every acquire gets its own
// holder, so leases taken through one lock stand in for other instances.
let pglite: PGlite;
let server: PGLiteSocketServer;
let port: number;

beforeAll(async () => {
  pglite = await PGlite.create();
  server = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1' });
  await server.start();
  port = Number(server.getServerConn().split(':').at(-1));
});

afterAll(async () => {
  await server.stop();
  await pglite.close();
});

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  await pglite.exec('drop table if exists tessellation_job_locks;');
});

async function start(
  providers: Provider[] = [],
): Promise<{ app: Application; lock: JobLock; db: Database }> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        postgres: {
          url: `postgres://postgres@127.0.0.1:${port}/postgres`,
          max: 1,
        },
      }),
      provideDatabase(),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return {
    app,
    lock: app.injector.get(JOB_LOCK),
    db: app.injector.get(Database),
  };
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 6, minute));

describe('provideJobLock', () => {
  it('lets one holder at a time take a job, once per scheduled time', async () => {
    const { lock } = await start([provideJobLock()]);

    const first = await lock.acquire('report', at(0));
    expect(first).toBeDefined();
    // Held: another instance's run for the same time, or the next, waits.
    expect(await lock.acquire('report', at(0))).toBeUndefined();
    expect(await lock.acquire('report', at(1))).toBeUndefined();
    // Other jobs have their own lock.
    const other = await lock.acquire('cleanup', at(0));
    expect(other).toBeDefined();

    await first?.release();
    // A replica that fires late for 6:00 finds the run already done.
    expect(await lock.acquire('report', at(0))).toBeUndefined();
    const next = await lock.acquire('report', at(1));
    expect(next).toBeDefined();

    await next?.release();
    await other?.release();
  });

  it('takes over a lease that ran out, such as from an instance that died', async () => {
    const { lock, db } = await start([provideJobLock()]);
    expect(await lock.acquire('report', at(0))).toBeDefined();
    expect(await lock.acquire('report', at(1))).toBeUndefined();

    await db.query(
      sql`update tessellation_job_locks set locked_until = now() - interval '1 second'`,
    );

    expect(await lock.acquire('report', at(1))).toBeDefined();
  });

  it('renews the lease while the job runs', async () => {
    const { lock, db } = await start([provideJobLock({ ttl: '1s' })]);
    const until = async (): Promise<number> => {
      const { rows } = await db.query<{ locked_until: Date | null }>(
        sql`select locked_until from tessellation_job_locks where name = 'report'`,
      );
      return rows[0]?.locked_until?.getTime() ?? 0;
    };

    const lease = await lock.acquire('report', at(0));
    const before = await until();
    await sleep(500);
    expect(await until()).toBeGreaterThan(before);

    await lease?.release();
    expect(await until()).toBe(0);
  });

  it('runs an exclusive job, which can still use the database', async () => {
    const counts: number[] = [];
    const { app } = await start([
      provideJobLock(),
      provideJob({
        name: 'report',
        schedule: '1h',
        exclusive: true,
        run: async () => {
          const { rows } = await app.injector
            .get(Database)
            .query<{ held: number }>(
              sql`select count(*)::int as held from tessellation_job_locks where holder is not null`,
            );
          counts.push(rows[0]?.held ?? -1);
        },
      }),
    ]);

    await app.injector.get(Scheduler).trigger('report');

    expect(counts).toEqual([1]);
    expect(app.injector.get(Scheduler).status()[0]?.lastOutcome).toBe(
      'success',
    );
  });

  it('rejects a bad ttl or table name', () => {
    expect(() => provideJobLock({ ttl: 10 })).toThrow(
      'needs a ttl of at least one second',
    );
    expect(() => provideJobLock({ table: 'locks; drop table x' })).toThrow(
      'needs a lowercase table name',
    );
  });
});
