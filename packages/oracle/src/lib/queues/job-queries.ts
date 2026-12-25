import type { JobState, StoredJob } from '@tessellation/core';
import type { ClaimedJob, JobReference } from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';

import { Value } from '../binds.js';
import { sql } from '../sql.js';
import { UNFINISHED_STATES } from './schema.js';

export const UNFINISHED = sql.unsafe(UNFINISHED_STATES);

const KEY_IN_USE = sql`case when state in ${UNFINISHED} then key end`;

export const STORED = sql`id, key, data, state, priority, attempt,
  max_attempts as attempts, run_at as "runAt", result, error,
  created_at as "createdAt", finished_at as "finishedAt"`;

export interface JobRow {
  readonly id: string;
  readonly key: string | null;
  readonly data: string | null;
  readonly state: JobState;
  readonly priority: number;
  readonly attempt: number;
  readonly attempts: number;
  readonly runAt: Date;
  readonly result: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}

export function held(
  { id, attempt }: Pick<ClaimedJob, 'id' | 'attempt'>,
  worker: string,
): SqlQuery {
  return sql`id = ${id} and attempt = ${attempt}
    and worker = ${worker} and state = 'active'`;
}

export function referred(job: JobReference): SqlQuery {
  return 'id' in job ? sql`id = ${job.id}` : sql`${KEY_IN_USE} = ${job.key}`;
}

export function listed(ids: readonly string[]): SqlQuery {
  return sql`(
    select /*+ cardinality(given 10) */ given.id
    from json_table(${long(JSON.stringify(ids))}, '$[*]' columns (id number path '$')) given
  )`;
}

export function long(text: string | null | undefined): Value {
  return new Value('longText', text ?? null);
}

export function parsed(json: string | null): unknown {
  return json === null ? null : JSON.parse(json);
}

export function storedJob(row: JobRow): StoredJob {
  return { ...row, data: parsed(row.data), result: parsed(row.result) };
}
