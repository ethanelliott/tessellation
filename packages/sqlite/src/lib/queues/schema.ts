import { sql } from '../sql.js';

export const JOBS_SCHEMA = [
  sql`create table if not exists tessellation_jobs (
    id integer primary key autoincrement,
    queue text not null,
    key text,
    data text,
    state text not null check (state in ('waiting', 'ready', 'delayed', 'active', 'done', 'failed')),
    priority integer not null,
    attempt integer not null default 0,
    max_attempts integer not null,
    backoff real not null,
    run_at integer not null,
    worker text,
    locked_until integer,
    result text,
    error text,
    trace text,
    created_at integer not null,
    finished_at integer
  )`,
  sql`create index if not exists tessellation_jobs_ready
    on tessellation_jobs (queue, priority desc, run_at, id) where state = 'ready'`,
  sql`create index if not exists tessellation_jobs_delayed
    on tessellation_jobs (queue, run_at) where state = 'delayed'`,
  sql`create index if not exists tessellation_jobs_active
    on tessellation_jobs (locked_until) where state = 'active'`,
  sql`create index if not exists tessellation_jobs_finished
    on tessellation_jobs (state, finished_at) where state in ('done', 'failed')`,
  sql`create unique index if not exists tessellation_jobs_key
    on tessellation_jobs (queue, key) where state in ('waiting', 'ready', 'delayed', 'active')`,
  sql`create index if not exists tessellation_jobs_waiting
    on tessellation_jobs (id) where state = 'waiting'`,
  sql`create table if not exists tessellation_job_waits (
    job_id integer not null references tessellation_jobs on delete cascade,
    on_id integer not null references tessellation_jobs on delete cascade,
    position integer not null,
    primary key (job_id, on_id)
  ) without rowid`,
  sql`create index if not exists tessellation_job_waits_on
    on tessellation_job_waits (on_id)`,
  sql`create table if not exists tessellation_job_steps (
    job_id integer not null references tessellation_jobs on delete cascade,
    kind text not null check (kind in ('step', 'sleep', 'wait', 'event')),
    name text not null,
    position integer not null,
    value text,
    saved_at integer not null,
    primary key (job_id, kind, name, position)
  )`,
];
