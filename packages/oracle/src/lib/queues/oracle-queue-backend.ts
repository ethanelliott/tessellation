import { inject, QueuesConfig, type StoredJob } from '@tessellation/core';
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

import { Value } from '../binds.js';
import type { OracleDatabase } from '../database.js';
import type { DatabaseDefinition } from '../definition.js';
import { returning, sql } from '../sql.js';
import { inMs, msAgo, NOW } from '../time.js';
import {
  held,
  type JobRow,
  listed,
  long,
  parsed,
  referred,
  STORED,
  storedJob,
  UNFINISHED,
} from './job-queries.js';
import { OracleJobSteps } from './oracle-job-steps.js';
import { JOBS_SCHEMA, LAST_TABLE } from './schema.js';

const CLEANED = 1000;

const HELD_UP = sql`exists (
  select 1 from tessellation_job_waits waits
    join tessellation_jobs earlier on earlier.id = waits.on_id
  where waits.job_id = job.id and earlier.state <> 'done'
)`;

const LATEST_OF_KEY = sql`not exists (
  select 1 from tessellation_jobs later
  where later.queue = job.queue and later.key = job.key
    and later.state = 'failed' and later.id > job.id
)`;

type ReadyJob = Omit<ClaimedJob, 'data'> & { readonly data: string | null };

export class OracleQueueBackend implements QueueBackend {
  readonly system = 'oracle';
  private readonly db: OracleDatabase;
  private readonly lockDuration = inject(QueuesConfig).lockDuration;
  private readonly worker = randomHex(16);
  readonly steps: StepBackend;
  private readonly wakers = new Map<string, Set<() => void>>();

  constructor(database: DatabaseDefinition) {
    this.db = inject(database);
    this.steps = new OracleJobSteps(this.db, {
      worker: this.worker,
      changed: (update) => this.changed(update),
      announce: (queue) => this.announce([queue]),
    });
  }

  async start(): Promise<void> {
    await this.db.createTables(LAST_TABLE, JOBS_SCHEMA);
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
    const added = jobs.some(({ after }) => after.length > 0)
      ? await this.insertEach(queue, jobs)
      : await this.write(jobs.map((job) => insertion(queue, job)));
    await this.announce([queue]);
    return added;
  }

  private async insertEach(
    queue: string,
    jobs: readonly NewJob[],
  ): Promise<string[]> {
    return this.db.transaction(async () => {
      const added: string[] = [];
      for (const job of jobs) {
        const ids = await this.write([insertion(queue, job)]);
        for (const id of ids) {
          await this.wait(id, job.after);
        }
        added.push(...ids);
      }
      await this.db.afterCommit(() => this.releaseWaiting(isOneOf(added)));
      return added;
    });
  }

  private async write(insertions: readonly SqlQuery[]): Promise<string[]> {
    const { rows } = await this.db.writeRows(insertions, {
      conflict: undefined,
    });
    return idsOf(rows);
  }

  private async wait(id: string, after: readonly string[]): Promise<void> {
    if (after.length > 0) {
      await this.db.query(sql`
        insert into tessellation_job_waits (job_id, on_id, position)
        select ${id}, on_id, position
        from json_table(${long(JSON.stringify(after))}, '$[*]'
          columns (on_id number path '$', position for ordinality))`);
    }
  }

  async claim(queue: string, limit: number): Promise<ClaimedJob[]> {
    return this.db.transaction(async () => {
      const jobs = await this.db.many<ReadyJob>(sql`
        select /*+ index(job tessellation_jobs_ready) */ id, data, attempt,
          max_attempts as attempts, backoff, trace
        from tessellation_jobs job
        where queue = ${queue} and state = 'ready'
        order by priority desc, run_at, id
        fetch first ${limit} rows only for update skip locked`);
      if (jobs.length > 0) {
        await this.db.query(sql`
          update tessellation_jobs
          set state = 'active', attempt = attempt + 1, worker = ${this.worker},
            locked_until = ${inMs(this.lockDuration)}
          where id in ${listed(jobs.map(({ id }) => id))}`);
      }
      return jobs.map((job) => ({
        ...job,
        data: parsed(job.data),
        attempt: job.attempt + 1,
      }));
    });
  }

  async promote(queue: string): Promise<number | undefined> {
    await this.db.query(sql`
      update tessellation_jobs set state = 'ready'
      where queue = ${queue} and state = 'delayed' and run_at <= ${NOW}`);
    const next = await this.db.one<{ now: Date; due: Date | null }>(sql`
      select ${NOW} as now, min(run_at) as due from tessellation_jobs
      where queue = ${queue} and state = 'delayed'`);
    return next?.due
      ? Math.max(next.due.getTime() - next.now.getTime(), 0)
      : undefined;
  }

  async finish(jobs: readonly FinishedJob[]): Promise<Finished> {
    const { rows } = await this.db.writeRows(
      jobs.map(
        (job) => sql`
          update tessellation_jobs
          set state = 'done', result = ${long(job.result)}, error = null,
            finished_at = ${NOW}, worker = null, locked_until = null
          where ${held(job, this.worker)} ${returning({ id: 'digits' })}`,
      ),
    );
    const done = idsOf(rows);
    return { done: new Set(done), awaited: done };
  }

  async finishInTransaction(job: FinishedJob): Promise<Finished> {
    return this.finish([job]);
  }

  async releaseAfter(jobs: readonly string[]): Promise<void> {
    await this.releaseWaiting(sql`job.id in (
      select job_id from tessellation_job_waits where on_id in ${listed(jobs)}
    )`);
  }

  async releaseEvery(): Promise<void> {
    await this.releaseWaiting(sql`1 = 1`);
  }

  private async releaseWaiting(chosen: SqlQuery): Promise<void> {
    await this.changed(sql`
      update tessellation_jobs job
      set state = case when run_at > ${NOW} then 'delayed' else 'ready' end
      where state = 'waiting' and ${chosen} and not ${HELD_UP}`);
  }

  async results(id: string): Promise<unknown[]> {
    const rows = await this.db.many<{ result: string | null }>(sql`
      select result from tessellation_job_waits waits
        join tessellation_jobs earlier on earlier.id = waits.on_id
      where waits.job_id = ${id} order by position`);
    return rows.map(({ result }) => parsed(result));
  }

  async fail(
    job: ClaimedJob,
    { error, retryIn, attempt }: FailedAttempt,
  ): Promise<void> {
    await this.changed(sql`
      update tessellation_jobs
      set state = ${retryIn === undefined ? 'failed' : 'delayed'}, error = ${long(error)},
        attempt = ${attempt}, run_at = ${inMs(retryIn ?? 0)},
        finished_at = ${retryIn === undefined ? NOW : sql`null`},
        worker = null, locked_until = null
      where ${held(job, this.worker)}`);
  }

  async cancel(queue: string, job: JobReference): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      update tessellation_jobs
      set state = 'failed', error = 'Cancelled.', finished_at = ${NOW},
        worker = null, locked_until = null
      where queue = ${queue} and ${referred(job)} and state in ${UNFINISHED}`);
    return rowCount > 0;
  }

  async release(queue: string, jobs: readonly ClaimedJob[]): Promise<void> {
    await this.changed(sql`
      update tessellation_jobs
      set state = 'ready', attempt = attempt - 1, worker = null, locked_until = null
      where queue = ${queue} and ${isOneOf(jobs.map(({ id }) => id))}
        and worker = ${this.worker} and state = 'active'`);
  }

  async renew(jobs: readonly string[]): Promise<ReadonlySet<string>> {
    const { rows } = await this.db.query(sql`
      update tessellation_jobs set locked_until = ${inMs(this.lockDuration)}
      where ${isOneOf(jobs)} and worker = ${this.worker} and state = 'active'
      ${returning({ id: 'digits' })}`);
    return new Set(idsOf(rows));
  }

  async rescue(): Promise<readonly RescuedJob[]> {
    return this.changed<RescuedJob>(
      sql`update tessellation_jobs
        set state = case when attempt < max_attempts then 'ready' else 'failed' end,
          finished_at = case when attempt < max_attempts then null else ${NOW} end,
          error = 'The worker stopped responding.', worker = null, locked_until = null
        where state = 'active' and locked_until < ${NOW}`,
      { id: 'digits', state: 'text' },
    );
  }

  async clean(state: 'done' | 'failed', keep: number): Promise<boolean> {
    return this.db.transaction(async () => {
      const old = await this.db.many<{ id: string }>(sql`
        select id from tessellation_jobs job
        where state = ${state} and finished_at < ${msAgo(keep)}
          and not exists (
            select 1 from tessellation_job_waits waits
              join tessellation_jobs later on later.id = waits.job_id
            where waits.on_id = job.id and job.state = 'done'
              and later.state in ${UNFINISHED}
          )
          and rownum <= ${CLEANED}
        for update skip locked`);
      await this.deleteWithWaiting(idsOf(old));
      return old.length >= CLEANED;
    });
  }

  private async deleteWithWaiting(ids: readonly string[]): Promise<void> {
    const gone = new Set(ids);
    let found = ids;
    while (found.length > 0) {
      const waiting = await this.db.many<{ id: string }>(sql`
        select distinct waits.job_id as id from tessellation_job_waits waits
          join tessellation_jobs earlier on earlier.id = waits.on_id
        where earlier.state <> 'done' and waits.on_id in ${listed(found)}`);
      found = idsOf(waiting).filter((id) => !gone.has(id));
      found.forEach((id) => gone.add(id));
    }
    if (gone.size > 0) {
      await this.db.query(
        sql`delete from tessellation_jobs where ${isOneOf([...gone])}`,
      );
    }
  }

  async retry(queue: string, id?: string): Promise<number> {
    const chosen = id === undefined ? LATEST_OF_KEY : sql`job.id = ${id}`;
    const retried = await this.changed(sql`
      update tessellation_jobs job
      set state = 'ready', attempt = 0, run_at = ${NOW}, finished_at = null
      where queue = ${queue} and state = 'failed' and ${chosen}
        and not exists (
          select 1 from tessellation_jobs other
          where other.queue = job.queue and other.key = job.key
            and other.state in ${UNFINISHED}
        )`);
    return retried.length;
  }

  async remove(queue: string, id: string): Promise<boolean> {
    return this.db.transaction(async () => {
      const found = await this.db.many<{ id: string }>(sql`
        select id from tessellation_jobs
        where queue = ${queue} and id = ${id} and state <> 'active' for update`);
      await this.deleteWithWaiting(idsOf(found));
      return found.length > 0;
    });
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
      order by finished_at desc, id desc fetch first ${limit} rows only`);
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
      where state in ('waiting', 'ready', 'delayed', 'active', 'failed')
      group by queue, state`);
  }

  private async changed<Row extends { readonly queue: string }>(
    update: SqlQuery,
    columns: Parameters<typeof returning>[0] = {},
  ): Promise<Row[]> {
    const rows = await this.db.many<Row>(
      sql`${update} ${returning({ queue: 'text', ...columns })}`,
    );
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

function insertion(queue: string, job: NewJob): SqlQuery {
  const due = sql`coalesce(${new Value('timestamp', job.runAt ?? null)}, ${inMs(job.delay)})`;
  const state = sql`case when ${due} > ${NOW} then 'delayed' else 'ready' end`;
  return sql`
    insert into tessellation_jobs
      (queue, key, data, state, priority, max_attempts, backoff, run_at, trace)
    values (${queue}, ${job.key ?? null}, ${long(JSON.stringify(job.data))},
      ${job.after.length === 0 ? state : sql`'waiting'`},
      ${job.priority}, ${job.attempts}, ${job.backoff}, ${due}, ${job.trace ?? null})
    ${returning({ id: 'digits' })}`;
}

function isOneOf(ids: readonly string[]): SqlQuery {
  return sql`id in ${listed(ids)}`;
}

function idsOf(rows: readonly Readonly<Record<string, unknown>>[]): string[] {
  return rows.map(({ id }) => String(id));
}
