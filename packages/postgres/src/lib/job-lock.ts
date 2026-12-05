import {
  inject,
  JOB_LOCK,
  type JobLease,
  type JobLock,
  Logger,
  provide,
  type Provider,
  randomHex,
  settings,
} from '@tessellation/core';

import { Database } from './database.js';

export interface JobLockOptions {
  /**
   * How long a lease lasts without renewal: milliseconds or a duration such
   * as `"30s"`. A running job renews it every third of this, so it only
   * matters when an instance dies mid-run: the job stays locked until the
   * lease runs out. Defaults to 60 seconds.
   */
  ttl?: string | number;
  /** The table that holds the leases. Defaults to `tessellation_job_locks`. */
  table?: string;
}

const DEFAULT_TABLE = 'tessellation_job_locks';
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * A `JOB_LOCK` backed by a PostgreSQL table, so a job with `exclusive: true`
 * runs on one instance at a time. Needs `provideDatabase()`.
 *
 * Each job has one row: who holds it, until when, and the latest scheduled
 * time an instance has claimed. An instance takes the lock only if nobody
 * holds it and nobody has started a run planned for the same time or later,
 * so a cron job runs once per scheduled time even when it finishes before
 * the other replicas get to it. Leases are renewed while the job runs and
 * expire if the instance dies.
 *
 * ```ts
 * providers: [
 *   provideDatabase(),
 *   provideJobLock(),
 *   provideJob({ name: 'report', schedule: '0 6 * * *', exclusive: true, run }),
 * ]
 * ```
 */
export function provideJobLock(options: JobLockOptions = {}): Provider[] {
  const ttl =
    options.ttl === undefined ? 60_000 : settings.parseDuration(options.ttl);
  if (ttl === undefined || ttl < 1000) {
    throw new Error(
      `provideJobLock() needs a ttl of at least one second, not ${JSON.stringify(options.ttl)}.`,
    );
  }
  const table = options.table ?? DEFAULT_TABLE;
  if (!IDENTIFIER.test(table)) {
    throw new Error(
      `provideJobLock() needs a lowercase table name, not ${JSON.stringify(table)}.`,
    );
  }
  return [
    provide(JOB_LOCK, { useFactory: () => new PostgresJobLock(ttl, table) }),
  ];
}

class PostgresJobLock implements JobLock {
  private readonly pool = inject(Database).pool;
  private readonly log = inject(Logger).child('postgres.jobs');
  private ready: Promise<void> | undefined;

  constructor(
    private readonly ttl: number,
    private readonly table: string,
  ) {}

  async acquire(job: string, scheduledAt: Date): Promise<JobLease | undefined> {
    await this.ensureTable();
    const holder = randomHex(16);
    // The pool, not Database.query: a lock must not join the caller's
    // transaction, or other instances would not see it until commit.
    const result = await this.pool.query({
      text: `insert into ${this.table} as lock (name, holder, locked_until, scheduled_at)
        values ($1, $2, now() + make_interval(secs => $3), $4)
        on conflict (name) do update
          set holder = excluded.holder,
              locked_until = excluded.locked_until,
              scheduled_at = excluded.scheduled_at
          where (lock.locked_until is null or lock.locked_until <= now())
            and lock.scheduled_at < excluded.scheduled_at
        returning holder`,
      values: [job, holder, this.ttl / 1000, scheduledAt],
    });
    if (result.rowCount !== 1) {
      return undefined;
    }

    const renewal = setInterval(() => {
      this.renew(job, holder).catch((error: unknown) => {
        this.log.warn('Could not renew a job lock', { job, err: error });
      });
    }, this.ttl / 3);
    renewal.unref();

    return {
      release: async () => {
        clearInterval(renewal);
        await this.pool.query({
          text: `update ${this.table} set holder = null, locked_until = null
            where name = $1 and holder = $2`,
          values: [job, holder],
        });
      },
    };
  }

  private async renew(job: string, holder: string): Promise<void> {
    const result = await this.pool.query({
      text: `update ${this.table} set locked_until = now() + make_interval(secs => $3)
        where name = $1 and holder = $2`,
      values: [job, holder, this.ttl / 1000],
    });
    if (result.rowCount !== 1) {
      this.log.warn(
        'Lost a job lock: its lease ran out, so another instance may run the job too',
        { job },
      );
    }
  }

  private ensureTable(): Promise<void> {
    this.ready ??= this.pool
      .query(
        `create table if not exists ${this.table} (
          name text primary key,
          holder text,
          locked_until timestamptz,
          scheduled_at timestamptz not null
        )`,
      )
      .then(
        () => undefined,
        (error: unknown) => {
          this.ready = undefined;
          throw error;
        },
      );
    return this.ready;
  }
}
