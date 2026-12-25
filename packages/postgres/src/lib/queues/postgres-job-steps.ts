import type {
  ClaimedJob,
  JobReference,
  SavedStep,
  StepBackend,
  StepKey,
} from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';

import type { PostgresDatabase } from '../database.js';
import { sql } from '../sql.js';

export const UNFINISHED = sql`('waiting', 'ready', 'delayed', 'active')`;

export class PostgresJobSteps implements StepBackend {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly options: {
      readonly worker: string;
      readonly announce: (queue: string | SqlQuery) => SqlQuery;
    },
  ) {}

  async suspend(
    job: ClaimedJob,
    { wait, eventsSeen }: { wait: number; eventsSeen: number },
  ): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.query(sql`
        select 1 from tessellation_jobs where ${held(job, this.options.worker)} for no key update`);
      const events = sql`(
        select count(*) from tessellation_job_steps
        where job_id = ${job.id} and kind = 'event'
      )`;
      await this.db.query(sql`
        with suspended as (
          update tessellation_jobs
          set state = case when ${wait}::float8 > 0 and ${events} <= ${eventsSeen}
              then 'delayed' else 'ready' end,
            run_at = now() + ${wait}::float8 * interval '1 ms',
            attempt = 0, error = null, worker = null, locked_until = null
          where ${held(job, this.options.worker)} returning queue
        )
        select ${this.options.announce(sql`queue`)} from suspended`);
    });
  }

  async list(id: string): Promise<SavedStep[]> {
    return this.db.many<SavedStep>(sql`
      select kind, name, position, value::text, saved_at as "savedAt"
      from tessellation_job_steps where job_id = ${id}
      order by saved_at, kind, name, position`);
  }

  async save(
    job: Pick<ClaimedJob, 'id' | 'attempt'>,
    { kind, name, position }: StepKey,
    value: string | undefined,
  ): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      insert into tessellation_job_steps (job_id, kind, name, position, value)
      select id, ${kind}, ${name}, ${position}, ${value ?? null}::json
      from tessellation_jobs where ${held(job, this.options.worker)} for no key update
      on conflict (job_id, kind, name, position) do update set value = excluded.value`);
    return rowCount > 0;
  }

  async emit(
    queue: string,
    reference: JobReference,
    { name, value }: { name: string; value: string | undefined },
  ): Promise<boolean> {
    return this.db.transaction(async () => {
      const job = await this.db.one<{ id: string }>(sql`
        select id::text from tessellation_jobs
        where queue = ${queue} and ${referred(reference)} and state <> 'done'
        for no key update`);
      if (job === undefined) {
        return false;
      }
      await this.db.query(sql`
        insert into tessellation_job_steps (job_id, kind, name, position, value)
        select ${job.id}, 'event', ${name}, count(*) + 1, ${value ?? null}::json
        from tessellation_job_steps
        where job_id = ${job.id} and kind = 'event' and name = ${name}`);
      await this.db.query(sql`
        update tessellation_jobs as job set state = 'ready', run_at = now()
        where id = ${job.id} and state = 'delayed' and attempt = 0 and exists (
          select 1 from tessellation_job_steps
          where job_id = job.id and kind = 'wait' and name = ${name}
        )`);
      await this.db.query(sql`
        select ${this.options.announce(queue)} from tessellation_jobs
        where id = ${job.id} and state = 'ready'`);
      return true;
    });
  }
}

export function held(
  { id, attempt }: Pick<ClaimedJob, 'id' | 'attempt'>,
  worker: string,
): SqlQuery {
  return sql`id = ${id} and attempt = ${attempt}
    and worker = ${worker} and state = 'active'`;
}

export function referred(job: JobReference): SqlQuery {
  return 'id' in job
    ? sql`id = ${job.id}`
    : sql`key = ${job.key} and state in ${UNFINISHED}`;
}
