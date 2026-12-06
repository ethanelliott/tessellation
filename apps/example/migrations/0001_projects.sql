-- Applied on start by provideDatabase(), once, in a transaction. Never edit
-- an applied migration: add a new file instead.

create table projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner text not null,
  created_at timestamptz not null default clock_timestamp(),
  -- Internal: never declared in a response schema, so never sent.
  audit_trail text[] not null default '{}'
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  title text not null,
  done boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default clock_timestamp()
);

create index tasks_by_project on tasks (project_id, created_at);
