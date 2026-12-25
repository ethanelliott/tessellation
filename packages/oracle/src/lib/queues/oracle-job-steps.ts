import type {
  ClaimedJob,
  JobReference,
  SavedStep,
  StepBackend,
  StepKey,
} from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';

import type { OracleDatabase } from '../database.js';
import { sql } from '../sql.js';
import { inMs, NOW } from '../time.js';
import { held, long, referred } from './job-queries.js';

export class OracleJobSteps implements StepBackend {
  constructor(
    private readonly db: OracleDatabase,
    private readonly options: {
      readonly worker: string;
      readonly changed: (update: SqlQuery) => Promise<unknown>;
      readonly announce: (queue: string) => Promise<void>;
    },
  ) {}

  async suspend(
    job: ClaimedJob,
    { wait, eventsSeen }: { wait: number; eventsSeen: number },
  ): Promise<void> {
    await this.db.transaction(async () => {
      if (!(await this.lock(job))) {
        return;
      }
      await this.options.changed(sql`
        update tessellation_jobs
        set state = case when ${wait} > 0 and (
            select count(*) from tessellation_job_steps
            where job_id = ${job.id} and kind = 'event'
          ) <= ${eventsSeen} then 'delayed' else 'ready' end,
          run_at = ${inMs(wait)},
          attempt = 0, error = null, worker = null, locked_until = null
        where ${held(job, this.options.worker)}`);
    });
  }

  async list(id: string): Promise<SavedStep[]> {
    return this.db.many<SavedStep>(sql`
      select kind, name, position, value, saved_at as "savedAt"
      from tessellation_job_steps where job_id = ${id}
      order by saved_at, kind, name, position`);
  }

  async save(
    job: Pick<ClaimedJob, 'id' | 'attempt'>,
    { kind, name, position }: StepKey,
    value: string | undefined,
  ): Promise<boolean> {
    return this.db.transaction(async () => {
      if (!(await this.lock(job))) {
        return false;
      }
      await this.db.query(sql`
        merge into tessellation_job_steps using dual
        on (job_id = ${job.id} and kind = ${kind} and name = ${name} and position = ${position})
        when matched then update set value = ${long(value)}
        when not matched then insert (job_id, kind, name, position, value)
          values (${job.id}, ${kind}, ${name}, ${position}, ${long(value)})`);
      return true;
    });
  }

  async emit(
    queue: string,
    reference: JobReference,
    { name, value }: { name: string; value: string | undefined },
  ): Promise<boolean> {
    return this.db.transaction(async () => {
      const job = await this.db.one<{ id: string }>(sql`
        select id from tessellation_jobs
        where queue = ${queue} and ${referred(reference)} and state <> 'done'
        for update`);
      if (job === undefined) {
        return false;
      }
      await this.db.query(sql`
        insert into tessellation_job_steps (job_id, kind, name, position, value)
        values (${job.id}, 'event', ${name}, (
          select count(*) + 1 from tessellation_job_steps
          where job_id = ${job.id} and kind = 'event' and name = ${name}
        ), ${long(value)})`);
      await this.db.query(sql`
        update tessellation_jobs set state = 'ready', run_at = ${NOW}
        where id = ${job.id} and state = 'delayed' and attempt = 0 and exists (
          select 1 from tessellation_job_steps
          where job_id = ${job.id} and kind = 'wait' and name = ${name}
        )`);
      await this.options.announce(queue);
      return true;
    });
  }

  private async lock(
    job: Pick<ClaimedJob, 'id' | 'attempt'>,
  ): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      select id from tessellation_jobs
      where ${held(job, this.options.worker)} for update`);
    return rowCount > 0;
  }
}
