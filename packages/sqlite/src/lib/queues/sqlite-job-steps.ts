import type {
  ClaimedJob,
  JobReference,
  SavedStep,
  StepBackend,
  StepKey,
} from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';

import type { SqliteDatabase } from '../database.js';
import { sql } from '../sql.js';

export const UNFINISHED = sql`('waiting', 'ready', 'delayed', 'active')`;

interface StepRow extends StepKey {
  readonly value: string | null;
  readonly savedAt: number;
}

export class SqliteJobSteps implements StepBackend {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly options: {
      readonly worker: string;
      readonly changed: (query: SqlQuery) => Promise<unknown>;
    },
  ) {}

  async suspend(
    job: ClaimedJob,
    { wait, eventsSeen }: { wait: number; eventsSeen: number },
  ): Promise<void> {
    await this.options.changed(sql`
      update tessellation_jobs
      set state = case when ${wait} > 0 and (
          select count(*) from tessellation_job_steps
          where job_id = ${job.id} and kind = 'event'
        ) <= ${eventsSeen} then 'delayed' else 'ready' end,
        run_at = ${Math.ceil(Date.now() + wait)},
        attempt = 0, error = null, worker = null, locked_until = null
      where ${held(job, this.options.worker)}
      returning queue`);
  }

  async list(id: string): Promise<SavedStep[]> {
    const rows = await this.db.many<StepRow>(sql`
      select kind, name, position, value, saved_at as savedAt
      from tessellation_job_steps where job_id = ${id}
      order by saved_at, rowid`);
    return rows.map((row) => ({ ...row, savedAt: new Date(row.savedAt) }));
  }

  async save(
    job: Pick<ClaimedJob, 'id' | 'attempt'>,
    { kind, name, position }: StepKey,
    value: string | undefined,
  ): Promise<boolean> {
    const { rowCount } = await this.db.query(sql`
      insert into tessellation_job_steps (job_id, kind, name, position, value, saved_at)
      select id, ${kind}, ${name}, ${position}, ${value ?? null}, ${Date.now()}
      from tessellation_jobs where ${held(job, this.options.worker)}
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
        select cast(id as text) as id from tessellation_jobs
        where queue = ${queue} and ${referred(reference)} and state <> 'done'`);
      if (job === undefined) {
        return false;
      }
      await this.db.query(sql`
        insert into tessellation_job_steps (job_id, kind, name, position, value, saved_at)
        select ${job.id}, 'event', ${name}, count(*) + 1, ${value ?? null}, ${Date.now()}
        from tessellation_job_steps
        where job_id = ${job.id} and kind = 'event' and name = ${name}`);
      await this.options.changed(sql`
        update tessellation_jobs set state = 'ready', run_at = ${Date.now()}
        where id = ${job.id} and state = 'delayed' and attempt = 0 and exists (
          select 1 from tessellation_job_steps
          where job_id = ${job.id} and kind = 'wait' and name = ${name}
        )
        returning queue`);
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
