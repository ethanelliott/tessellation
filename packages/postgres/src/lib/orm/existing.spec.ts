import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runSchemaCommand } from '@tessellation/orm/dialect';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { postgresCommand } from './command.js';

const name = `existing_${process.pid}`;
const server = inject('postgresUrl');
const url = Object.assign(new URL(server), { pathname: `/${name}` }).href;

const EXISTING = `
  create extension "uuid-ossp";
  create type user_role_enum as enum ('admin', 'it''s');
  create domain short as varchar(20) default 'x' constraint short_check check (length(value) > 0);
  create table migrations (id serial primary key, name varchar not null);
  create table tenant (id int primary key);
  create table "user" (
    id uuid default uuid_generate_v4() not null,
    "displayName" varchar(80) collate "C",
    role user_role_enum default 'admin' not null,
    roles user_role_enum[] default '{}' not null,
    nick short,
    "createdAt" timestamp default now() not null,
    email text not null,
    lowered text generated always as (lower(email)) stored,
    "tenantId" int,
    constraint "PK_cace4a159ff9f2512dd42373760" primary key (id),
    constraint "UQ_e12875dfb3b1d92d7d7c5377e22" unique (email),
    constraint "CHK_email" check (email like '%@%'),
    constraint "FK_tenant" foreign key ("tenantId") references tenant (id)
  );
  create table "Post" (
    id serial,
    number bigint generated always as identity (start with 100 increment by 10),
    title varchar not null default 'back\`tick \${x} \\n',
    "authorId" uuid,
    "parentId" int,
    constraint "PK_post" primary key (id),
    constraint "FK_author" foreign key ("authorId") references "user" (id) on delete cascade on update cascade deferrable initially deferred,
    constraint "FK_parent" foreign key ("parentId") references "Post" (id) on delete set null
  );
  create sequence ticket start 5;
  create table comment (id int default nextval('ticket') primary key, "postId" int references "Post", body text);
  create index "IDX_lower" on "user" (lower("displayName"), "createdAt" desc) where role = 'admin';
  create index "IDX_title" on "Post" using gin (to_tsvector('english', title));
  create function touch() returns trigger language plpgsql as $$ begin return new; end $$;
  create trigger touched before update on comment for each row execute function touch();
  insert into "user" (email) values ('ada@example.com');
`;

let directory: string;
let migrations: string;
let out: string[];
let errors: string[];

async function onServer(database: string, text: string): Promise<pg.Result> {
  const client = new pg.Client({ connectionString: database });
  await client.connect();
  try {
    return await client.query(text);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  await onServer(server, `drop database if exists ${name}`);
  await onServer(server, `create database ${name}`);
  await onServer(url, EXISTING);
});

afterAll(async () => {
  await onServer(server, `drop database if exists ${name} with (force)`);
});

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'existing-'));
  migrations = join(directory, 'migrations');
  mkdirSync(migrations);
  const orm = join(import.meta.dirname, '../../../../orm/src/index.ts');
  writeFileSync(
    join(directory, 'schema.ts'),
    `import { id, integer, relations, table, text, timestamp, uuid } from '${orm}';
     const casing = { casing: 'preserve' };
     export const users = table('user', { id: uuid().primaryKey(), displayName: text().nullable(), email: text().unique() }, casing);
     export const posts = table('Post', { id: id(), title: text(), authorId: uuid().nullable(), parentId: integer().nullable() }, casing);
     export const comments = table('comment', { id: id(), postId: integer().nullable(), body: text().nullable() }, casing);
     export const extra = table('extra', { id: id() });\n`,
  );
  return () => {
    rmSync(directory, { recursive: true, force: true });
  };
});

async function run(...args: string[]): Promise<number> {
  out = [];
  errors = [];
  return runSchemaCommand(
    [
      ...args,
      '--schema',
      join(directory, 'schema.ts'),
      '--migrations',
      migrations,
    ],
    postgresCommand({ directory, env: {} }),
    { out: (line) => out.push(line), error: (line) => errors.push(line) },
  );
}

it('writes the tables of an existing database as the first migration', async () => {
  await expect(
    run('generate', 'existing', '--baseline', '--url', url),
  ).resolves.toBe(0);

  const file = join(migrations, '0001_existing.ts');
  expect(errors).toEqual([
    'warning: these triggers of comment are left out: touched',
    'warning: the foreign key FK_tenant of user is left out, since tenant is',
  ]);
  expect(out).toEqual([
    `Wrote ${file}, with these tables: Post, comment, user`,
    'Left out, since --schema does not have them: migrations, tenant',
    'Not in the database, so for the next generate: extra',
  ]);
  expect(readFileSync(file, 'utf8')).toMatchInlineSnapshot(`
    "// The tables as another tool made them. Does nothing in the database that has them.
    // WARNING: these triggers of comment are left out: touched
    // WARNING: the foreign key FK_tenant of user is left out, since tenant is

    import type { MigrationContext } from '@tessellation/postgres';

    export async function up(db: MigrationContext): Promise<void> {
      const [found] = await db.query(\`select to_regclass('"Post"') is not null as exists\`);
      if (found?.exists === true) {
        return;
      }
      await db.query(\`create extension if not exists "uuid-ossp"\`);
      await db.query(\`create type user_role_enum as enum ('admin', 'it''s')\`);
      await db.query(\`create domain short as character varying(20) default 'x'::character varying constraint short_check CHECK (length(VALUE::text) > 0)\`);
      await db.query(\`create sequence "Post_id_seq" as integer\`);
      await db.query(\`create sequence ticket as bigint start with 5\`);
      await db.query(\`create table "Post" (
          "id" integer default nextval('"Post_id_seq"'::regclass) not null,
          "number" bigint generated always as identity (increment by 10 start with 100) not null,
          "title" character varying default 'back\\\`tick \\\${x} \\\\n'::character varying not null,
          "authorId" uuid,
          "parentId" integer,
          constraint "PK_post" PRIMARY KEY (id)
        )\`);
      await db.query(\`create table "comment" (
          "id" integer default nextval('ticket'::regclass) not null,
          "postId" integer,
          "body" text,
          constraint "comment_pkey" PRIMARY KEY (id)
        )\`);
      await db.query(\`create table "user" (
          "id" uuid default uuid_generate_v4() not null,
          "displayName" character varying(80) collate "C",
          "role" user_role_enum default 'admin'::user_role_enum not null,
          "roles" user_role_enum[] default '{}'::user_role_enum[] not null,
          "nick" short,
          "createdAt" timestamp without time zone default now() not null,
          "email" text not null,
          "lowered" text generated always as (lower(email)) stored,
          "tenantId" integer,
          constraint "PK_cace4a159ff9f2512dd42373760" PRIMARY KEY (id),
          constraint "UQ_e12875dfb3b1d92d7d7c5377e22" UNIQUE (email),
          constraint "CHK_email" CHECK (email ~~ '%@%'::text)
        )\`);
      await db.query(\`alter sequence "Post_id_seq" owned by "Post"."id"\`);
      await db.query(\`CREATE INDEX "IDX_title" ON "Post" USING gin (to_tsvector('english'::regconfig, title::text))\`);
      await db.query(\`CREATE INDEX "IDX_lower" ON "user" USING btree (lower("displayName"::text), "createdAt" DESC) WHERE role = 'admin'::user_role_enum\`);
      await db.query(\`alter table "Post" add constraint "FK_author" FOREIGN KEY ("authorId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED\`);
      await db.query(\`alter table "Post" add constraint "FK_parent" FOREIGN KEY ("parentId") REFERENCES "Post"(id) ON DELETE SET NULL\`);
      await db.query(\`alter table "comment" add constraint "comment_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"(id)\`);
    }
    "
  `);
}, 60_000);

it('does nothing where the tables are, and leaves the rest to generate', async () => {
  await run('generate', 'existing', '--baseline', '--url', url);
  await expect(run('generate', 'adopt')).resolves.toBe(0);
  expect(readdirSync(migrations).sort()).toEqual([
    '0001_existing.ts',
    '0002_adopt.ts',
  ]);
  rmSync(join(migrations, '0002_adopt.ts'));

  await expect(run('migrate', '--database', url)).resolves.toBe(0);
  expect(errors).toEqual([]);
  const { rows } = await onServer(url, 'select email from "user"');
  expect(rows).toEqual([{ email: 'ada@example.com' }]);
  await expect(run('rollback', '--database', url)).resolves.toBe(1);
  expect(errors.join()).toContain('it has no down step');
}, 60_000);

it('checks the migrations at a database without touching its tables', async () => {
  await run('generate', 'existing', '--baseline', '--url', url);
  await run('generate', 'adopt');
  writeFileSync(
    join(migrations, '0003_seed.sql'),
    `insert into "user" (id, email) values (uuid_generate_v5(uuid_ns_dns(), 'x'), 'x@example.com');`,
  );

  await expect(run('check', '--url', url)).resolves.toBe(0);

  expect(errors).toEqual([]);
  const { rows } = await onServer(
    url,
    `select to_regclass('extra') as added, (select count(*)::int from "user") as users,
       (select count(*)::int from pg_namespace where nspname like 'tessellation_scratch_%') as schemas`,
  );
  expect(rows).toEqual([{ added: null, users: 1, schemas: 0 }]);
}, 60_000);

it('says why a migration does not find the type of an extension', async () => {
  writeFileSync(
    join(migrations, '0001_first.sql'),
    'create table t (name citext);',
  );
  await onServer(url, 'create extension citext');
  try {
    await expect(run('check', '--url', url)).resolves.toBe(1);
  } finally {
    await onServer(url, 'drop extension citext');
  }
  expect(errors.join()).toContain(
    'installed among tables, here citext, uuid-ossp. Leave out --url, or name an empty database. Migration 0001_first.sql failed.',
  );
}, 60_000);

it('says what it cannot carry over', async () => {
  await onServer(
    url,
    `create type pair as (a int, b int);
     create function next_code() returns text language sql as $$ select 'x' $$;
     create table extra (id int, code text default next_code(), pair pair) partition by list (id);
     alter table extra enable row level security;`,
  );
  try {
    await expect(
      run('generate', 'existing', '--baseline', '--url', url),
    ).resolves.toBe(0);
  } finally {
    await onServer(
      url,
      'drop table extra; drop type pair; drop function next_code();',
    );
  }
  expect(errors).toEqual([
    'warning: these triggers of comment are left out: touched',
    'warning: extra is partitioned, and is written as an ordinary table',
    'warning: the row security of extra is left out',
    'warning: the type pair is not an enum or a domain: create it in the migration yourself',
    'warning: the function next_code() is used by these tables: create it in the migration yourself',
    'warning: the foreign key FK_tenant of user is left out, since tenant is',
    'warning: could not build it to compare: Migration 0001_existing.ts failed. type "pair" does not exist',
  ]);
}, 60_000);

it('says what is missing', async () => {
  await expect(run('generate', 'existing', '--baseline')).resolves.toBe(1);
  expect(errors).toEqual([
    '--baseline needs --url, with the database to read.',
  ]);

  await expect(
    run('generate', 'existing', '--baseline', '--url', server),
  ).resolves.toBe(1);
  expect(errors.join()).toContain('has none of the tables');

  writeFileSync(join(migrations, '0001_first.sql'), 'select 1;');
  await expect(
    run('generate', 'existing', '--baseline', '--url', url),
  ).resolves.toBe(1);
  expect(errors.join()).toContain('already has 0001_first.sql');

  writeFileSync(join(migrations, '0001_first.sql'), 'select nothing;');
  await expect(run('check')).resolves.toBe(1);
  expect(errors).toEqual([
    'Migration 0001_first.sql failed. column "nothing" does not exist',
  ]);
});
