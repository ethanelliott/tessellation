import {
  inject,
  Logger,
  QueuesConfig,
  type StoredJob,
} from '@tessellation/core';
import {
  Batcher,
  type ClaimedJob,
  type FailedAttempt,
  type Finished,
  type FinishedJob,
  type JobCount,
  type JobReference,
  type NewJob,
  type QueueBackend,
  randomHex,
  type RescuedJob,
  type StepBackend,
} from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';
import type pg from 'pg';

import type { PostgresDatabase } from '../database.js';
import type { DatabaseDefinition } from '../definition.js';
import { type Listener, Listeners } from '../listener.js';
import { sql } from '../sql.js';
import {
  held,
  PostgresJobSteps,
  referred,
  UNFINISHED,
} from './postgres-job-steps.js';
import { createJobsTable } from './schema.js';

const CHANNEL = 'tessellation_jobs';
const WAITING_CHANNEL = 'tessellation_jobs_waiting';
const CLEANED = 1000;

const LATEST_OF_KEY = sql`not exists (
  select 1 from tessellation_jobs as later
  where later.queue = job.queue and later.key = job.key
    and later.state = 'failed' and later.id > job.id
)`;

const STORED = sql`id::text, key, data, state, priority, attempt,
  max_attempts as attempts, run_at as "runAt", result, error,
  created_at as "createdAt", finished_at as "finishedAt"`;

const WITH_WAITING = sql`gone as (
  select id from old
  union
  select waits.job_id from gone
    join tessellation_jobs as earlier on earlier.id = gone.id and earlier.state <> 'done'
    join tessellation_job_waits as waits on waits.on_id = gone.id
)`;

interface FinishedRow {
  readonly id: string;
  readonly awaited: boolean;
}

export class PostgresQueueBackend implements QueueBackend {
  readonly system = 'postgresql';
  private readonly db: PostgresDatabase;
  private readonly options = inject(QueuesConfig);
  private readonly listeners = inject(Listeners);
  private readonly log = inject(Logger).child('queues');
  private readonly worker = randomHex(16);
  readonly steps: StepBackend;

  constructor(private readonly database: DatabaseDefinition) {
    this.db = inject(database);
    this.steps = new PostgresJobSteps(this.db, {
      worker: this.worker,
      announce: (queue) => this.announce(queue),
    });
  }

  async start(): Promise<void> {
    await createJobsTable(this.db.pool);
    if (this.options.workers && this.options.notify) {
      this.watchWaiting();
    }
  }

  transaction<R>(fn: () => Promise<R>): Promise<R> {
    return this.db.transaction(fn);
  }

  onAdded(queue: string, wake: () => void): () => void {
    if (!this.options.notify) {
      return () => undefined;
    }
    return this.listener().subscribe({
      channel: CHANNEL,
      receive: (added) => {
        if (added === queue) {
          wake();
        }
      },
      connected: wake,
    });
  }

  private watchWaiting(): void {
    const added = new Batcher<string>((jobs) =>
      this.releaseWaiting(sql`id = any(${jobs}::bigint[])`),
    );
    this.listener().subscribe({
      channel: WAITING_CHANNEL,
      receive: (id) => {
        added.add(id).catch((error: unknown) => {
          this.log.warn('Could not look at a waiting job', {
            jobId: id,
            err: error,
          });
        });
      },
    });
  }

  private listener(): Listener {
    return this.listeners.for(this.database, this.db.pool.options);
  }

  async insert(queue: string, jobs: readonly NewJob[]): Promise<string[]> {
    const rows = await this.db.many<{ id: string }>(sql`
      with given as materialized (
        select nextval('tessellation_jobs_id_seq') as id, given.*,
          coalesce("runAt", clock_timestamp() + delay * interval '1 ms') as due,
          exists (
            select 1 from tessellation_jobs as earlier
            where earlier.id = any(after) and earlier.state <> 'done'
          ) as waits
        from json_to_recordset(${JSON.stringify(jobs)}::json) as given (
          key text, data json, priority integer, attempts integer,
          backoff double precision, delay double precision,
          "runAt" timestamptz, after bigint[], trace text
        )
      ), added as (
        insert into tessellation_jobs
          (id, queue, key, data, state, priority, max_attempts, backoff, run_at, trace)
        overriding system value
        select id, ${queue}, key, data,
          case when waits then 'waiting'
            when due > clock_timestamp() then 'delayed' else 'ready' end,
          priority, attempts, backoff, due, trace
        from given
        on conflict (queue, key) where state in ${UNFINISHED} do nothing
        returning id, state
      ), linked as (
        insert into tessellation_job_waits (job_id, on_id, position)
        select added.id, on_id, position from added join given using (id)
          cross join unnest(after) with ordinality as earlier (on_id, position)
      )
      select id::text, ${this.announceAdded(queue)} from added order by added.id`);
    return rows.map(({ id }) => id);
  }

  async claim(queue: string, limit: number): Promise<ClaimedJob[]> {
    return this.rows<ClaimedJob>(sql`
      with next as materialized (
        select id from tessellation_jobs
        where queue = ${queue} and state = 'ready'
        order by priority desc, run_at, id
        limit ${limit} for no key update skip locked
      )
      update tessellation_jobs as job
      set state = 'active', attempt = attempt + 1, worker = ${this.worker},
        locked_until = now() + ${this.options.lockDuration} * interval '1 ms'
      from next where job.id = next.id
      returning job.id::text, data, attempt, max_attempts as attempts, backoff, trace`);
  }

  async promote(queue: string): Promise<number | undefined> {
    const [found] = await this.rows<{ wait: number | null }>(sql`
      with due as materialized (
        select id from tessellation_jobs
        where queue = ${queue} and state = 'delayed' and run_at <= now()
        order by run_at limit 1000 for no key update skip locked
      ), promoted as (
        update tessellation_jobs as job set state = 'ready'
        from due where job.id = due.id
      )
      select extract(epoch from min(run_at) - now())::float8 * 1000 as wait
      from tessellation_jobs
      where queue = ${queue} and state = 'delayed' and run_at > now()`);
    return found.wait ?? undefined;
  }

  async finish(jobs: readonly FinishedJob[]): Promise<Finished> {
    return finishedOf(await this.rows<FinishedRow>(this.finishing(jobs)));
  }

  async finishInTransaction(job: FinishedJob): Promise<Finished> {
    return finishedOf(await this.db.many<FinishedRow>(this.finishing([job])));
  }

  async releaseAfter(jobs: readonly string[]): Promise<void> {
    await this.releaseWaiting(sql`id in (
      select job_id from tessellation_job_waits
      where on_id = any(${jobs}::bigint[])
    )`);
  }

  async releaseEvery(): Promise<void> {
    await this.releaseWaiting(sql`true`);
  }

  async results(id: string): Promise<unknown[]> {
    const rows = await this.rows<{ result: unknown }>(sql`
      select result from tessellation_job_waits as waits
        join tessellation_jobs as earlier on earlier.id = waits.on_id
      where waits.job_id = ${id} order by position`);
    return rows.map(({ result }) => result);
  }

  private async releaseWaiting(chosen: SqlQuery): Promise<void> {
    await this.rows(sql`
      with released as (
        update tessellation_jobs as job
        set state = case when run_at > now() then 'delayed' else 'ready' end
        where state = 'waiting' and ${chosen} and not exists (
          select 1 from tessellation_job_waits as waits
            join tessellation_jobs as earlier on earlier.id = waits.on_id
          where waits.job_id = job.id and earlier.state <> 'done'
        )
        returning queue
      )
      select ${this.announce(sql`queue`)} from released`);
  }

  async fail(
    job: ClaimedJob,
    { error, retryIn, attempt }: FailedAttempt,
  ): Promise<void> {
    await this.rows(sql`
      update tessellation_jobs
      set state = ${retryIn === undefined ? 'failed' : 'delayed'}, error = ${withoutNul(error)},
        attempt = ${attempt},
        run_at = now() + ${retryIn ?? 0} * interval '1 ms',
        finished_at = ${retryIn === undefined ? sql`now()` : null},
        worker = null, locked_until = null
      where ${held(job, this.worker)}`);
  }

  async cancel(queue: string, job: JobReference): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      update tessellation_jobs
      set state = 'failed', error = 'Cancelled.', finished_at = now(),
        worker = null, locked_until = null
      where queue = ${queue} and ${referred(job)} and state in ${UNFINISHED}`);
    return rowCount > 0;
  }

  async release(queue: string, jobs: readonly ClaimedJob[]): Promise<void> {
    await this.rows(sql`
      with released as (
        update tessellation_jobs
        set state = 'ready', attempt = attempt - 1, worker = null, locked_until = null
        where id = any(${jobs.map(({ id }) => id)}::bigint[])
          and worker = ${this.worker} and state = 'active'
        returning id
      )
      select ${this.announce(queue)} from released`);
  }

  async renew(jobs: readonly string[]): Promise<Set<string>> {
    return ids(
      await this.rows(sql`
        update tessellation_jobs
        set locked_until = now() + ${this.options.lockDuration} * interval '1 ms'
        where id = any(${jobs}::bigint[])
          and worker = ${this.worker} and state = 'active'
        returning id::text`),
    );
  }

  async rescue(): Promise<RescuedJob[]> {
    return this.rows(sql`
      with rescued as (
        update tessellation_jobs
        set state = case when attempt < max_attempts then 'ready' else 'failed' end,
          finished_at = case when attempt < max_attempts then null else now() end,
          error = 'The worker stopped responding.', worker = null, locked_until = null
        where state = 'active' and locked_until < now()
        returning id, queue, state
      )
      select id::text, queue, state, ${this.announce(sql`queue`)} from rescued`);
  }

  async clean(state: 'done' | 'failed', keep: number): Promise<boolean> {
    const removed = await this.rows(sql`
      with recursive old as materialized (
        select id from tessellation_jobs as job
        where state = ${state} and finished_at < now() - ${keep} * interval '1 ms'
          and not exists (
            select 1 from tessellation_job_waits as waits
              join tessellation_jobs as later on later.id = waits.job_id
            where waits.on_id = job.id and job.state = 'done'
              and later.state in ${UNFINISHED}
          )
        limit ${CLEANED} for update skip locked
      ), ${WITH_WAITING}
      delete from tessellation_jobs as job using gone where job.id = gone.id
      returning 1`);
    return removed.length >= CLEANED;
  }

  async retry(queue: string, id?: string): Promise<number> {
    const chosen = id === undefined ? LATEST_OF_KEY : sql`id = ${id}`;
    const rows = await this.db.many(sql`
      with retried as (
        update tessellation_jobs as job
        set state = 'ready', attempt = 0, run_at = now(), finished_at = null
        where queue = ${queue} and state = 'failed' and ${chosen}
          and not exists (
            select 1 from tessellation_jobs as other
            where other.queue = job.queue and other.key = job.key
              and other.state in ${UNFINISHED}
          )
        returning id
      )
      select ${this.announce(queue)} from retried`);
    return rows.length;
  }

  async remove(queue: string, id: string): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      with recursive old as (
        select id from tessellation_jobs
        where queue = ${queue} and id = ${id} and state <> 'active'
      ), ${WITH_WAITING}
      delete from tessellation_jobs as job using gone where job.id = gone.id`);
    return rowCount > 0;
  }

  async find(queue: string, id: string): Promise<StoredJob | undefined> {
    return this.db.one<StoredJob>(sql`
      select ${STORED} from tessellation_jobs where queue = ${queue} and id = ${id}`);
  }

  async failed(queue: string, limit: number): Promise<StoredJob[]> {
    return this.db.many<StoredJob>(sql`
      select ${STORED} from tessellation_jobs
      where queue = ${queue} and state = 'failed'
      order by finished_at desc, id desc limit ${limit}`);
  }

  async counts(queue: string): Promise<JobCount[]> {
    return this.db.many<JobCount>(sql`
      select queue, state, count(*)::float8 as count from tessellation_jobs
      where queue = ${queue} group by queue, state`);
  }

  async unfinished(): Promise<JobCount[]> {
    return this.rows<JobCount>(sql`
      select queue, state, count(*)::float8 as count from tessellation_jobs
      where state <> 'done' group by queue, state`);
  }

  private finishing(jobs: readonly FinishedJob[]): SqlQuery {
    return sql`
      update tessellation_jobs as job
      set state = 'done', result = finished.result, error = null,
        finished_at = clock_timestamp(), worker = null, locked_until = null
      from unnest(
        ${jobs.map(({ id }) => id)}::bigint[],
        ${jobs.map(({ attempt }) => attempt)}::integer[],
        ${jobs.map(({ result }) => result ?? null)}::json[]
      ) as finished (id, attempt, result)
      where job.id = finished.id and job.attempt = finished.attempt
        and worker = ${this.worker} and state = 'active'
      returning job.id::text, exists (
        select 1 from tessellation_job_waits where on_id = job.id
      ) as awaited`;
  }

  private announce(queue: string | SqlQuery): SqlQuery {
    return this.options.notify
      ? sql`pg_notify(${CHANNEL}, ${queue})`
      : sql`null as announced`;
  }

  private announceAdded(queue: string): SqlQuery {
    return this.options.notify
      ? sql`case when state = 'waiting'
          then pg_notify(${WAITING_CHANNEL}, id::text)
          else pg_notify(${CHANNEL}, ${queue}) end`
      : sql`null as announced`;
  }

  private async rows<Row extends pg.QueryResultRow>({
    text,
    values,
  }: SqlQuery): Promise<Row[]> {
    const { rows } = await this.db.pool.query<Row>(text, [...values]);
    return rows;
  }
}

function ids(rows: { id: string }[]): Set<string> {
  return new Set(rows.map(({ id }) => id));
}

function finishedOf(rows: readonly FinishedRow[]): Finished {
  return {
    done: new Set(rows.map(({ id }) => id)),
    awaited: rows.filter(({ awaited }) => awaited).map(({ id }) => id),
  };
}

function withoutNul(text: string): string {
  return text.replaceAll('\0', '\uFFFD');
}
