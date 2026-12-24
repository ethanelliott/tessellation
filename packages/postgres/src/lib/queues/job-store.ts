import type { SqlQuery } from '@tessellation/orm';
import type pg from 'pg';

import type { PostgresDatabase } from '../database.js';
import { sql } from '../sql.js';
import type { JobState, NewJob, StoredJob } from './job.js';

export const CHANNEL = 'tessellation_jobs';
const CLEANED = 1000;

export interface ClaimedJob {
  readonly id: string;
  readonly data: unknown;
  readonly attempt: number;
  readonly attempts: number;
  readonly backoff: number;
  readonly trace: string | null;
}

export interface FinishedJob {
  readonly id: string;
  readonly attempt: number;
  readonly result: string | undefined;
}

export interface FailedAttempt {
  readonly error: string;
  readonly retryIn: number | undefined;
}

export interface JobCount {
  readonly queue: string;
  readonly state: JobState;
  readonly count: number;
}

const STORED = sql`id::text, key, data, state, priority, attempt,
  max_attempts as attempts, run_at as "runAt", result, error,
  created_at as "createdAt", finished_at as "finishedAt"`;

export class JobStore {
  constructor(
    private readonly db: PostgresDatabase,
    readonly worker: string,
    private readonly options: { notify: boolean; lockDuration: number },
  ) {}

  async insert(queue: string, jobs: readonly NewJob[]): Promise<string[]> {
    const rows = await this.db.many<{ id: string }>(sql`
      with given as (
        select *, coalesce("runAt", clock_timestamp() + delay * interval '1 ms') as due
        from json_to_recordset(${JSON.stringify(jobs)}::json) as given (
          key text, data json, priority integer, attempts integer,
          backoff double precision, delay double precision,
          "runAt" timestamptz, trace text
        )
      ), added as (
        insert into tessellation_jobs
          (queue, key, data, state, priority, max_attempts, backoff, run_at, trace)
        select ${queue}, key, data,
          case when due > clock_timestamp() then 'delayed' else 'ready' end,
          priority, attempts, backoff, due, trace
        from given
        on conflict (queue, key) where state in ('ready', 'delayed', 'active') do nothing
        returning id
      )
      select id::text, ${this.announce(queue)} from added order by added.id`);
    return rows.map(({ id }) => id);
  }

  async claim(queue: string, limit: number): Promise<ClaimedJob[]> {
    return this.rows<ClaimedJob>(sql`
      with next as materialized (
        select id from tessellation_jobs
        where queue = ${queue} and state = 'ready'
        order by priority desc, run_at, id
        limit ${limit} for update skip locked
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
        order by run_at limit 1000 for update skip locked
      ), promoted as (
        update tessellation_jobs as job set state = 'ready'
        from due where job.id = due.id
      )
      select extract(epoch from min(run_at) - now())::float8 * 1000 as wait
      from tessellation_jobs
      where queue = ${queue} and state = 'delayed' and run_at > now()`);
    return found.wait ?? undefined;
  }

  async finish(jobs: readonly FinishedJob[]): Promise<Set<string>> {
    return ids(await this.rows(this.finishing(jobs)));
  }

  async finishInTransaction(job: FinishedJob): Promise<boolean> {
    const { rowCount } = await this.db.query(this.finishing([job]));
    return rowCount === 1;
  }

  async fail(
    { id, attempt }: ClaimedJob,
    { error, retryIn }: FailedAttempt,
  ): Promise<void> {
    await this.rows(sql`
      update tessellation_jobs
      set state = ${retryIn === undefined ? 'failed' : 'delayed'}, error = ${error},
        run_at = now() + ${retryIn ?? 0} * interval '1 ms',
        finished_at = ${retryIn === undefined ? sql`now()` : null},
        worker = null, locked_until = null
      where ${this.held(id, attempt)}`);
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

  async rescue(): Promise<{ id: string; queue: string; state: JobState }[]> {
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
      with old as materialized (
        select id from tessellation_jobs
        where state = ${state} and finished_at < now() - ${keep} * interval '1 ms'
        limit ${CLEANED} for update skip locked
      )
      delete from tessellation_jobs as job using old where job.id = old.id returning 1`);
    return removed.length === CLEANED;
  }

  async retry(queue: string, chosen: SqlQuery): Promise<number> {
    const rows = await this.db.many(sql`
      with retried as (
        update tessellation_jobs as job
        set state = 'ready', attempt = 0, run_at = now(), finished_at = null
        where queue = ${queue} and state = 'failed' and ${chosen}
          and not exists (
            select 1 from tessellation_jobs as other
            where other.queue = job.queue and other.key = job.key
              and other.state in ('ready', 'delayed', 'active')
          )
        returning id
      )
      select ${this.announce(queue)} from retried`);
    return rows.length;
  }

  async remove(queue: string, id: string): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      delete from tessellation_jobs
      where queue = ${queue} and id = ${id} and state <> 'active'`);
    return rowCount === 1;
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
      returning job.id::text`;
  }

  private held(id: string, attempt: number): SqlQuery {
    return sql`id = ${id} and attempt = ${attempt}
      and worker = ${this.worker} and state = 'active'`;
  }

  private announce(queue: string | SqlQuery): SqlQuery {
    return this.options.notify
      ? sql`pg_notify(${CHANNEL}, ${queue})`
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
