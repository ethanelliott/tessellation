import {
  inject,
  type JobState,
  QueuesConfig,
  type StoredJob,
} from '@tessellation/core';
import {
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

import type { SqliteDatabase } from '../database.js';
import type { DatabaseDefinition } from '../definition.js';
import { sql } from '../sql.js';
import { JOBS_SCHEMA } from './schema.js';
import {
  held,
  referred,
  SqliteJobSteps,
  UNFINISHED,
} from './sqlite-job-steps.js';

const CLEANED = 1000;

const HELD_UP = sql`exists (
  select 1 from tessellation_job_waits as waits
    join tessellation_jobs as earlier on earlier.id = waits.on_id
  where waits.job_id = job.id and earlier.state <> 'done'
)`;

const LATEST_OF_KEY = sql`not exists (
  select 1 from tessellation_jobs as later
  where later.queue = job.queue and later.key = job.key
    and later.state = 'failed' and later.id > job.id
)`;

const STORED = sql`cast(id as text) as id, key, data, state, priority, attempt,
  max_attempts as attempts, run_at as runAt, result, error,
  created_at as createdAt, finished_at as finishedAt`;

const WITH_WAITING = sql`gone (id) as (
  select id from old
  union
  select waits.job_id from gone
    join tessellation_jobs as earlier on earlier.id = gone.id and earlier.state <> 'done'
    join tessellation_job_waits as waits on waits.on_id = gone.id
)`;

interface JobRow {
  readonly id: string;
  readonly key: string | null;
  readonly data: string | null;
  readonly state: JobState;
  readonly priority: number;
  readonly attempt: number;
  readonly attempts: number;
  readonly runAt: number;
  readonly result: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly finishedAt: number | null;
}

export class SqliteQueueBackend implements QueueBackend {
  readonly system = 'sqlite';
  private readonly db: SqliteDatabase;
  private readonly lockDuration = inject(QueuesConfig).lockDuration;
  private readonly worker = randomHex(16);
  readonly steps: StepBackend;
  private readonly wakers = new Map<string, Set<() => void>>();

  constructor(database: DatabaseDefinition) {
    this.db = inject(database);
    this.steps = new SqliteJobSteps(this.db, {
      worker: this.worker,
      changed: (query) => this.changed(query),
    });
  }

  async start(): Promise<void> {
    for (const statement of JOBS_SCHEMA) {
      await this.db.query(statement);
    }
  }

  onAdded(queue: string, wake: () => void): () => void {
    const wakers = this.wakers.get(queue) ?? new Set();
    this.wakers.set(queue, wakers.add(wake));
    return () => wakers.delete(wake);
  }

  transaction<R>(fn: () => Promise<R>): Promise<R> {
    return this.db.transaction(fn);
  }

  async insert(queue: string, jobs: readonly NewJob[]): Promise<string[]> {
    return this.db.transaction(async () => {
      const added: string[] = [];
      for (const job of jobs) {
        const id = await this.insertOne(queue, job);
        if (id !== undefined) {
          added.push(id);
        }
      }
      await this.announce([queue]);
      return added;
    });
  }

  private async insertOne(
    queue: string,
    job: NewJob,
  ): Promise<string | undefined> {
    const now = Date.now();
    const due = job.runAt?.getTime() ?? now + job.delay;
    const after = JSON.stringify(job.after);
    const row = await this.db.one<{ id: string }>(sql`
      insert into tessellation_jobs
        (queue, key, data, state, priority, max_attempts, backoff, run_at, trace, created_at)
      values (
        ${queue}, ${job.key ?? null}, ${job.data === undefined ? null : JSON.stringify(job.data)},
        case when exists (
          select 1 from tessellation_jobs
          where id in (select value from json_each(${after})) and state <> 'done'
        ) then 'waiting' else ${due > now ? 'delayed' : 'ready'} end,
        ${job.priority}, ${job.attempts}, ${job.backoff}, ${Math.ceil(due)},
        ${job.trace ?? null}, ${now}
      )
      on conflict (queue, key) where state in ${UNFINISHED} do nothing
      returning cast(id as text) as id`);
    if (row !== undefined && job.after.length > 0) {
      await this.db.query(sql`
        insert into tessellation_job_waits (job_id, on_id, position)
        select ${row.id}, value, key from json_each(${after})`);
    }
    return row?.id;
  }

  async claim(queue: string, limit: number): Promise<ClaimedJob[]> {
    const jobs = await this.db.many<ClaimedJob & { data: string | null }>(sql`
      update tessellation_jobs
      set state = 'active', attempt = attempt + 1, worker = ${this.worker},
        locked_until = ${this.lockedUntil()}
      where id in (
        select id from tessellation_jobs
        where queue = ${queue} and state = 'ready'
        order by priority desc, run_at, id limit ${limit}
      )
      returning cast(id as text) as id, data, attempt,
        max_attempts as attempts, backoff, trace`);
    return jobs.map((job) => ({ ...job, data: parsed(job.data) }));
  }

  async promote(queue: string): Promise<number | undefined> {
    const now = Date.now();
    await this.db.query(sql`
      update tessellation_jobs set state = 'ready'
      where queue = ${queue} and state = 'delayed' and run_at <= ${now}`);
    const next = await this.db.value<number | null>(sql`
      select min(run_at) from tessellation_jobs
      where queue = ${queue} and state = 'delayed'`);
    return typeof next === 'number' ? next - now : undefined;
  }

  async finish(jobs: readonly FinishedJob[]): Promise<Finished> {
    const rows = await this.db.many<{ id: string; awaited: number }>(sql`
      update tessellation_jobs as job
      set state = 'done', result = finished.result, error = null,
        finished_at = ${Date.now()}, worker = null, locked_until = null
      from (
        select value ->> 'id' as id, value ->> 'attempt' as attempt,
          value ->> 'result' as result
        from json_each(${JSON.stringify(jobs)})
      ) as finished
      where job.id = cast(finished.id as integer) and job.attempt = finished.attempt
        and worker = ${this.worker} and state = 'active'
      returning cast(id as text) as id, exists (
        select 1 from tessellation_job_waits where on_id = tessellation_jobs.id
      ) as awaited`);
    return {
      done: new Set(rows.map(({ id }) => id)),
      awaited: rows.filter(({ awaited }) => awaited === 1).map(({ id }) => id),
    };
  }

  async finishInTransaction(job: FinishedJob): Promise<Finished> {
    return this.finish([job]);
  }

  async releaseAfter(jobs: readonly string[]): Promise<void> {
    await this.releaseWaiting(sql`job.id in (
      select job_id from tessellation_job_waits
      where on_id in ${listed(jobs)}
    )`);
  }

  async releaseEvery(): Promise<void> {
    await this.releaseWaiting(sql`true`);
  }

  private async releaseWaiting(chosen: SqlQuery): Promise<void> {
    await this.changed(sql`
      update tessellation_jobs as job
      set state = case when run_at > ${Date.now()} then 'delayed' else 'ready' end
      where state = 'waiting' and ${chosen} and not ${HELD_UP}
      returning queue`);
  }

  async results(id: string): Promise<unknown[]> {
    const rows = await this.db.many<{ result: string | null }>(sql`
      select result from tessellation_job_waits as waits
        join tessellation_jobs as earlier on earlier.id = waits.on_id
      where waits.job_id = ${id} order by position`);
    return rows.map(({ result }) => parsed(result));
  }

  async fail(
    job: ClaimedJob,
    { error, retryIn, attempt }: FailedAttempt,
  ): Promise<void> {
    const now = Date.now();
    await this.changed(sql`
      update tessellation_jobs
      set state = ${retryIn === undefined ? 'failed' : 'delayed'}, error = ${error},
        attempt = ${attempt},
        run_at = ${Math.ceil(now + (retryIn ?? 0))},
        finished_at = ${retryIn === undefined ? now : null},
        worker = null, locked_until = null
      where ${held(job, this.worker)}
      returning queue`);
  }

  async cancel(queue: string, job: JobReference): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      update tessellation_jobs
      set state = 'failed', error = 'Cancelled.', finished_at = ${Date.now()},
        worker = null, locked_until = null
      where queue = ${queue} and ${referred(job)} and state in ${UNFINISHED}`);
    return rowCount > 0;
  }

  async release(queue: string, jobs: readonly ClaimedJob[]): Promise<void> {
    await this.changed(sql`
      update tessellation_jobs
      set state = 'ready', attempt = attempt - 1, worker = null, locked_until = null
      where queue = ${queue} and id in ${listed(jobs.map(({ id }) => id))}
        and worker = ${this.worker} and state = 'active'
      returning queue`);
  }

  async renew(jobs: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.db.many<{ id: string }>(sql`
      update tessellation_jobs set locked_until = ${this.lockedUntil()}
      where id in ${listed(jobs)} and worker = ${this.worker} and state = 'active'
      returning cast(id as text) as id`);
    return new Set(rows.map(({ id }) => id));
  }

  async rescue(): Promise<readonly RescuedJob[]> {
    const now = Date.now();
    return this.changed<RescuedJob>(sql`
      update tessellation_jobs
      set state = case when attempt < max_attempts then 'ready' else 'failed' end,
        finished_at = case when attempt < max_attempts then null else ${now} end,
        error = 'The worker stopped responding.', worker = null, locked_until = null
      where state = 'active' and locked_until < ${now}
      returning cast(id as text) as id, queue, state`);
  }

  async clean(state: 'done' | 'failed', keep: number): Promise<boolean> {
    const oldest = Number.isFinite(keep) ? Date.now() - keep : 0;
    const { rowCount } = await this.db.query(sql`
      with recursive old as materialized (
        select id from tessellation_jobs as job
        where state = ${state} and finished_at < ${Math.floor(oldest)}
          and not exists (
            select 1 from tessellation_job_waits as waits
              join tessellation_jobs as later on later.id = waits.job_id
            where waits.on_id = job.id and job.state = 'done'
              and later.state in ${UNFINISHED}
          )
        limit ${CLEANED}
      ), ${WITH_WAITING}
      delete from tessellation_jobs where id in (select id from gone)`);
    return rowCount >= CLEANED;
  }

  async retry(queue: string, id?: string): Promise<number> {
    const chosen = id === undefined ? LATEST_OF_KEY : sql`job.id = ${id}`;
    const retried = await this.changed(sql`
      update tessellation_jobs as job
      set state = 'ready', attempt = 0, run_at = ${Date.now()}, finished_at = null
      where queue = ${queue} and state = 'failed' and ${chosen}
        and not exists (
          select 1 from tessellation_jobs as other
          where other.queue = job.queue and other.key = job.key
            and other.state in ${UNFINISHED}
        )
      returning queue`);
    return retried.length;
  }

  async remove(queue: string, id: string): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      with recursive old as (
        select id from tessellation_jobs
        where queue = ${queue} and id = ${id} and state <> 'active'
      ), ${WITH_WAITING}
      delete from tessellation_jobs where id in (select id from gone)`);
    return rowCount > 0;
  }

  async find(queue: string, id: string): Promise<StoredJob | undefined> {
    const row = await this.db.one<JobRow>(sql`
      select ${STORED} from tessellation_jobs
      where queue = ${queue} and id = ${id}`);
    return row === undefined ? undefined : storedJob(row);
  }

  async failed(queue: string, limit: number): Promise<StoredJob[]> {
    const rows = await this.db.many<JobRow>(sql`
      select ${STORED} from tessellation_jobs
      where queue = ${queue} and state = 'failed'
      order by finished_at desc, tessellation_jobs.id desc limit ${limit}`);
    return rows.map((row) => storedJob(row));
  }

  async counts(queue: string): Promise<JobCount[]> {
    return this.db.many<JobCount>(sql`
      select queue, state, count(*) as count from tessellation_jobs
      where queue = ${queue} group by queue, state`);
  }

  async unfinished(): Promise<JobCount[]> {
    return this.db.many<JobCount>(sql`
      select queue, state, count(*) as count from tessellation_jobs
      where state <> 'done' group by queue, state`);
  }

  private lockedUntil(): number {
    return Math.ceil(Date.now() + this.lockDuration);
  }

  private async changed<Row extends { readonly queue: string }>(
    query: SqlQuery,
  ): Promise<Row[]> {
    const rows = await this.db.many<Row>(query);
    await this.announce(rows.map(({ queue }) => queue));
    return rows;
  }

  private async announce(queues: readonly string[]): Promise<void> {
    await this.db.afterCommit(() => {
      for (const queue of new Set(queues)) {
        this.wakers.get(queue)?.forEach((wake) => {
          wake();
        });
      }
    });
  }
}

function listed(ids: readonly string[]): SqlQuery {
  return sql`(select value from json_each(${JSON.stringify(ids)}))`;
}

function parsed(json: string | null): unknown {
  return json === null ? null : JSON.parse(json);
}

function storedJob(row: JobRow): StoredJob {
  return {
    ...row,
    data: parsed(row.data),
    result: parsed(row.result),
    runAt: new Date(row.runAt),
    createdAt: new Date(row.createdAt),
    finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt),
  };
}
