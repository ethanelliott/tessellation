import type pg from 'pg';

const CREATE = `
  select pg_advisory_xact_lock(hashtext('tessellation_jobs'));
  create table if not exists tessellation_jobs (
    id bigint generated always as identity primary key,
    queue text not null,
    key text,
    data json,
    state text not null check (state in ('waiting', 'ready', 'delayed', 'active', 'done', 'failed')),
    priority integer not null,
    attempt integer not null default 0,
    max_attempts integer not null,
    backoff double precision not null,
    run_at timestamptz not null,
    worker text,
    locked_until timestamptz,
    result json,
    error text,
    trace text,
    created_at timestamptz not null default now(),
    finished_at timestamptz
  );
  create index if not exists tessellation_jobs_ready
    on tessellation_jobs (queue, priority desc, run_at, id) where state = 'ready';
  create index if not exists tessellation_jobs_delayed
    on tessellation_jobs (queue, run_at) where state = 'delayed';
  create index if not exists tessellation_jobs_active
    on tessellation_jobs (locked_until) where state = 'active';
  create index if not exists tessellation_jobs_finished
    on tessellation_jobs (state, finished_at) where state in ('done', 'failed');
  create unique index if not exists tessellation_jobs_key
    on tessellation_jobs (queue, key) where state in ('waiting', 'ready', 'delayed', 'active');
  create index if not exists tessellation_jobs_waiting
    on tessellation_jobs (id) where state = 'waiting';
  create table if not exists tessellation_job_waits (
    job_id bigint not null references tessellation_jobs on delete cascade,
    on_id bigint not null references tessellation_jobs on delete cascade,
    position integer not null,
    primary key (job_id, on_id)
  );
  create index if not exists tessellation_job_waits_on
    on tessellation_job_waits (on_id);
  create table if not exists tessellation_job_steps (
    job_id bigint not null references tessellation_jobs on delete cascade,
    kind text not null check (kind in ('step', 'sleep', 'wait', 'event')),
    name text not null,
    position integer not null,
    value json,
    saved_at timestamptz not null default clock_timestamp(),
    primary key (job_id, kind, name, position)
  );
`;

export async function createJobsTable(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ found: boolean }>(
    `select to_regclass('tessellation_job_steps') is not null as found`,
  );
  if (!rows[0]?.found) {
    await pool.query(CREATE);
  }
}
