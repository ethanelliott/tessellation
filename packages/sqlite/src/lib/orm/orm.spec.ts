import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  audit,
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideAudit,
  provideConfigValues,
  runInInjectionContext,
  withActor,
} from '@tessellation/core';
import {
  anyOf,
  type AnyTable,
  array,
  auditStore,
  auditTable,
  avg,
  bigint,
  boolean,
  bytes,
  check,
  contains,
  count,
  countDistinct,
  createdAt,
  date,
  decimal,
  factory,
  gt,
  gte,
  id,
  index,
  integer,
  json,
  lt,
  max,
  min,
  ne,
  oneOf,
  overlaps,
  real,
  relations,
  sum,
  table,
  text,
  unique,
  updatedAt,
  uuid,
  type Where,
} from '@tessellation/orm';
import { generateMigration, runSchemaCommand } from '@tessellation/orm/dialect';
import { afterEach, describe, expect, it } from 'vitest';

import { Database, provideDatabase, sql } from '../../index.js';
import { sqliteCommand } from './command.js';
import { sqliteSchema } from './schema-dialect.js';
import { migratedSchema } from './scratch.js';

const users = table('users', {
  id: id(),
  email: text().unique(),
  name: text(),
  admin: boolean().default(false),
  createdAt: createdAt(),
});

const recipeColumns = {
  id: uuid().primaryKey().defaultFn(randomUUID),
  title: text(),
  servings: integer().default(2),
  views: bigint().default(0n),
  rating: real().nullable(),
  tags: json<string[]>().default([]),
  course: oneOf(['starter', 'main', 'dessert']),
  cookedOn: date().nullable(),
  photo: bytes().nullable(),
  authorId: integer(),
  updatedAt: updatedAt(),
};

const recipeTable = table('recipes', recipeColumns, {
  indexes: (columns) => [index(columns.authorId, columns.course)],
});

const stepTable = table('steps', {
  id: id(),
  recipeId: uuid(),
  position: integer(),
  body: text(),
});

const { recipes, steps } = relations(
  { recipes: recipeTable, steps: stepTable, users },
  {
    recipes: (r) => ({
      author: r.one('users', 'authorId', { onDelete: 'cascade' }),
      steps: r.many('steps', 'recipeId'),
    }),
    steps: (r) => ({
      recipe: r.one('recipes', 'recipeId', { onDelete: 'cascade' }),
    }),
  },
);

const tables = [users, recipes, steps];

const apps: Application[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orm-sqlite-'));
  directories.push(directory);
  return directory;
}

async function generate(
  defined: readonly AnyTable[],
  directory: string,
  name: string,
): Promise<string> {
  const generated = await generateMigration({
    tables: defined,
    current: await migratedSchema(directory),
    dialect: sqliteSchema,
    directory,
    name,
  });
  return generated?.source ?? '';
}

async function start(
  defined: readonly AnyTable[],
  sqlite: Record<string, unknown>,
): Promise<{ db: Database; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ sqlite }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase({ tables: defined }),
    ],
  });
  apps.push(app);
  await app.start();
  return { db: app.injector.get(Database), logs };
}

function differences(logs: readonly LogRecord[]): unknown[] {
  return logs
    .filter((record) => record.message.includes('table definitions'))
    .map((record) => record.fields['difference']);
}

describe('sqlite schema', () => {
  it('generates a migration that makes the tables, and then finds no drift', async () => {
    const migrations = scratch();
    const text = await generate(tables, migrations, 'create recipes');
    expect(text).toContain('"id" integer not null primary key autoincrement');
    expect(text).toContain(
      `"created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    );
    expect(text).toContain(
      'constraint "recipes_author_id_fkey" foreign key ("author_id") references "users" ("id") on delete cascade',
    );

    const { db, logs } = await start(tables, {
      path: ':memory:',
      migrations,
    });
    expect(differences(logs)).toEqual([]);
    await expect(db.schemaChanges(tables)).resolves.toEqual([]);
    await expect(generate(tables, migrations, 'again')).resolves.toBe('');
  });

  it('takes defaults that are expressions', async () => {
    const migrations = scratch();
    const invites = table('invites', {
      id: id(),
      code: text().defaultSql('lower(hex(randomblob(8)))'),
    });

    const source = await generate([invites], migrations, 'invites');
    expect(source).toContain('default (lower(hex(randomblob(8))))');
    const { db, logs } = await start([invites], {
      path: ':memory:',
      migrations,
    });

    expect(differences(logs)).toEqual([]);
    const { code } = await db.from(invites).insert({});
    expect(code).toMatch(/^[\da-f]{16}$/);
  });

  it('rebuilds a table it cannot alter in place, keeping its rows', async () => {
    const migrations = scratch();
    const file = join(scratch(), 'app.db');
    await generate([users], migrations, 'create users');
    const first = await start([users], { path: file, migrations });
    await first.db
      .from(users)
      .insert({ email: 'ada@example.com', name: 'Ada' });
    await apps.splice(0)[0]?.stop();

    const changed = table('users', {
      id: id(),
      email: text().unique(),
      name: text().nullable(),
      admin: boolean().default(true),
      nickname: text().nullable().index(),
    });
    const text2 = await generate([changed], migrations, 'change users');
    expect(text2).toContain('export const transaction = false;');
    expect(text2).toContain(
      'insert into "users__new" ("id", "email", "name", "admin") select "id", "email", "name", "admin" from "users"',
    );
    expect(text2).toContain(
      '// WARNING: users.created_at is dropped with its data',
    );

    const { db, logs } = await start([changed], { path: file, migrations });
    expect(differences(logs)).toEqual([]);
    await expect(db.from(changed).find()).resolves.toEqual([
      {
        id: 1,
        email: 'ada@example.com',
        name: 'Ada',
        admin: false,
        nickname: null,
      },
    ]);
    await expect(db.value(sql`pragma foreign_keys`)).resolves.toBe(1);

    await expect(db.rollback()).resolves.toEqual(['0002_change_users.ts']);
    await expect(db.schemaChanges([users])).resolves.toEqual([]);
    await expect(db.from(users).find()).resolves.toMatchObject([
      { id: 1, email: 'ada@example.com', name: 'Ada', admin: false },
    ]);
    await expect(db.value(sql`pragma foreign_keys`)).resolves.toBe(1);
  });

  it('builds descending and partial indexes, keeps them through a rebuild, and rolls them back', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const indexed = (
      rating: string,
      columns: typeof recipeColumns = recipeColumns,
    ): AnyTable[] => [
      users,
      steps,
      relations(
        {
          recipes: table('recipes', columns, {
            indexes: (c) => [
              index(c.authorId, c.course),
              index(c.servings.desc(), c.title),
              unique(c.title).where(`${c.rating.sql} ${rating}`),
            ],
          }),
          users,
        },
        {
          recipes: (r) => ({
            author: r.one('users', 'authorId', { onDelete: 'cascade' }),
          }),
        },
      ).recipes,
    ];
    const second = await generate(indexed('is not null'), migrations, 'index');
    expect(second).toContain(
      'create index "recipes_servings_title_idx" on "recipes" ("servings" desc, "title")',
    );
    expect(second).toMatch(
      /create unique index "recipes_title_[0-9a-f]{8}_key" on "recipes" \("title"\) where "rating" is not null/,
    );
    const third = await generate(indexed('> 3'), migrations, 'reword');
    expect(third).toMatch(/drop index "recipes_title_[0-9a-f]{8}_key"/);
    const rebuilt = indexed('> 3', {
      ...recipeColumns,
      views: bigint().default(1n),
    });
    const fourth = await generate(rebuilt, migrations, 'rebuild');
    expect(fourth).toContain('alter table "recipes__new" rename to "recipes"');

    const { db } = await start(rebuilt, { path: ':memory:', migrations });
    await expect(db.schemaChanges(rebuilt)).resolves.toEqual([]);
    await db.rollback(2);
    await expect(db.schemaChanges(indexed('is not null'))).resolves.toEqual([]);
    await db.rollback();
    await expect(db.schemaChanges(tables)).resolves.toEqual([]);

    const gin = table(
      'notes',
      { id: id(), tags: json<string[]>() },
      {
        indexes: (c) => [index(c.tags).using('gin')],
      },
    );
    await expect(generate([gin], scratch(), 'gin')).rejects.toThrow(
      'Index notes_tags_idx uses gin; SQLite only builds btree indexes.',
    );
  });

  it('rolls back a failed migration that manages its own transaction', async () => {
    const migrations = scratch();
    const { db } = await start([], { path: ':memory:', migrations });
    writeFileSync(
      join(migrations, '0001_broken.sql'),
      [
        '-- tessellation: no-transaction',
        'pragma foreign_keys = off;',
        'begin;',
        'create table kept (x integer);',
        'insert into missing values (1);',
        'commit;',
        'pragma foreign_keys = on;',
      ].join('\n'),
    );

    await expect(db.migrate()).rejects.toThrow(
      'Migration 0001_broken.sql failed.',
    );
    await expect(
      db.value(sql`select count(*) from sqlite_schema where name = 'kept'`),
    ).resolves.toBe(0);
    await expect(db.value(sql`pragma foreign_keys`)).resolves.toBe(1);
  });

  it('adds a nullable column in place', async () => {
    const migrations = scratch();
    await generate([users], migrations, 'create users');
    const changed = table('users', {
      id: id(),
      email: text().unique(),
      name: text(),
      admin: boolean().default(false),
      createdAt: createdAt(),
      bio: text().nullable(),
    });

    const text2 = await generate([changed], migrations, 'add bio');
    expect(text2).not.toContain('transaction = false');
    expect(text2).toContain(
      'await db.query(`alter table "users" add column "bio" text`);',
    );
    expect(text2).toContain(
      'await db.query(`alter table "users" drop column "bio"`);',
    );
  });

  it('warns on start when the database differs, or fails if told to', async () => {
    const migrations = scratch();
    await generate([users], migrations, 'create users');
    const changed = table('users', {
      id: id(),
      email: text(),
      name: text(),
      admin: boolean().default(false),
      createdAt: createdAt(),
      bio: text().nullable(),
    });

    const { logs } = await start([changed], { path: ':memory:', migrations });
    expect(differences(logs)).toEqual([
      'index users_email_key on users is in the database but not defined',
      'users.bio is defined but not in the database',
    ]);
    await expect(
      start([changed], { path: ':memory:', migrations, checkSchema: 'fail' }),
    ).rejects.toThrow(/users\.bio is defined but not in the database/);
  });

  it('runs the migration commands with the config files', async () => {
    const migrations = scratch();
    const schema = join(scratch(), 'schema.ts');
    const orm = join(import.meta.dirname, '../../../../orm/src/index.ts');
    writeFileSync(
      schema,
      `import { id, table, text } from '${orm}';\nexport const notes = table('notes', { id: id(), body: text() });\n`,
    );
    const file = join(scratch(), 'app.db');
    const config = scratch();
    writeFileSync(
      join(config, 'application.yaml'),
      `sqlite:\n  path: ${file}\n  migrations: ${migrations}\n`,
    );
    const lines: string[] = [];
    const run = async (...args: string[]): Promise<number> =>
      runSchemaCommand(args, sqliteCommand({ directory: config, env: {} }), {
        out: (line) => lines.push(line),
        error: (line) => lines.push(line),
      });

    await expect(run('check', '--schema', schema)).resolves.toBe(1);
    await expect(
      run('generate', 'create notes', '--schema', schema),
    ).resolves.toBe(0);
    expect(
      readFileSync(join(migrations, '0001_create_notes.ts'), 'utf8'),
    ).toContain('create table "notes"');
    await expect(run('check', '--schema', schema)).resolves.toBe(0);

    await expect(run('status')).resolves.toBe(0);
    expect(lines).toContain('pending 0001_create_notes.ts');
    const inDatabase = ['--schema', schema, '--database', file];
    await expect(run('check', ...inDatabase)).resolves.toBe(1);
    expect(lines).toContain('table notes is defined but not in the database');
    await expect(run('migrate')).resolves.toBe(0);
    expect(lines).toContain('Applied 0001_create_notes.ts');
    await expect(run('check', ...inDatabase)).resolves.toBe(0);
    await expect(run('rollback')).resolves.toBe(0);
    expect(lines).toContain('Rolled back 0001_create_notes.ts');
    const { db } = await start([], { path: file });
    await expect(
      db.value(sql`select count(*) from sqlite_schema where name = 'notes'`),
    ).resolves.toBe(0);

    const other = join(scratch(), 'other.db');
    await expect(
      run('check', '--schema', schema, '--database', other),
    ).resolves.toBe(1);
    expect(existsSync(other)).toBe(false);
    await expect(
      run('migrate', '--database', other, '--config', 'reporting'),
    ).resolves.toBe(1);
    expect(lines.at(-1)).toBe(
      'No migrations directory: set reporting.migrations in the config files, or pass --migrations.',
    );
    await expect(
      run('migrate', '--database', other, '--migrations', migrations),
    ).resolves.toBe(0);
  });
});

describe('sqlite repository', () => {
  it('reads and writes every column type, and loads relations', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const { db } = await start(tables, { path: ':memory:', migrations });

    const ada = await db
      .from(users)
      .insert({ email: 'ada@example.com', name: 'Ada' });
    expect(ada).toMatchObject({ id: 1, admin: false });
    expect(ada.createdAt).toBeInstanceOf(Date);

    const soup = await db.from(recipes).insert({
      title: 'Soup',
      course: 'starter',
      authorId: ada.id,
      views: 2n ** 40n,
      tags: ['warm', 'quick'],
      cookedOn: '2026-12-07',
      photo: new Uint8Array([1, 2, 3]),
      rating: 4.5,
    });
    expect(soup).toMatchObject({
      servings: 2,
      views: 2n ** 40n,
      tags: ['warm', 'quick'],
      cookedOn: '2026-12-07',
      rating: 4.5,
    });
    expect([...(soup.photo ?? [])]).toEqual([1, 2, 3]);
    await db.from(stepTable).insertMany([
      { recipeId: soup.id, position: 2, body: 'Simmer' },
      { recipeId: soup.id, position: 1, body: 'Chop' },
    ]);

    const found = (
      await db.from(recipes).find({
        where: { servings: gte(2), course: anyOf(['starter', 'main']) },
        with: { author: true, steps: true },
      })
    ).at(0);
    expect(found?.author.name).toBe('Ada');
    expect(found?.steps.map((step) => step.body)).toEqual(['Simmer', 'Chop']);

    const updated = (
      await db.from(recipes).update({ id: soup.id }, { servings: 4 })
    ).at(0);
    expect(updated?.servings).toBe(4);
    expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(
      soup.updatedAt.getTime(),
    );

    const renamed = await db
      .from(users)
      .upsert(
        { email: 'ada@example.com', name: 'Ada L.' },
        { conflict: ['email'] },
      );
    expect(renamed).toMatchObject({ id: ada.id, name: 'Ada L.' });

    await db.from(users).delete({ id: ada.id });
    await expect(db.from(recipes).count()).resolves.toBe(0);
    await expect(
      db.from(stepTable).exists({ recipeId: soup.id }),
    ).resolves.toBe(false);
  });
  it('rolls back everything a test wrote, with rows from factories', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const { db } = await start(tables, { path: ':memory:', migrations });
    const people = factory(users, (n) => ({
      email: `user${n}@example.com`,
      name: `User ${n}`,
    }));
    const dishes = factory(recipes, (n) => ({
      title: `Dish ${n}`,
      course: 'main' as const,
      authorId: 0,
    }));

    const test = await db.testTransaction();
    const ada = await people.create(db, { name: 'Ada' });
    const made = await dishes.createMany(db, 3, (n) => ({
      authorId: ada.id,
      servings: n,
    }));
    expect(made.map((dish) => [dish.title, dish.servings])).toEqual([
      ['Dish 1', 1],
      ['Dish 2', 2],
      ['Dish 3', 3],
    ]);
    await db.transaction(async () => {
      await people.create(db);
    });
    await expect(
      db.transaction(async () => {
        await people.create(db);
        throw new Error('undo');
      }),
    ).rejects.toThrow('undo');
    expect(await db.from(users).count()).toBe(2);
    await expect(db.testTransaction()).rejects.toThrow(
      'A test transaction is already open.',
    );

    await test.rollback();
    await test.rollback();
    expect(await db.from(users).count()).toBe(0);
    expect(await db.from(recipes).count()).toBe(0);

    {
      await using second = await db.testTransaction();
      expect(second).toBeDefined();
      await people.create(db);
      expect(await db.from(users).count()).toBe(1);
    }
    expect(await db.from(users).count()).toBe(0);
  });

  it('keeps the stored id and advances updatedAt when an upsert updates', async () => {
    const accounts = table('accounts', {
      id: uuid().primaryKey().defaultFn(randomUUID),
      email: text().unique(),
      name: text(),
      updatedAt: updatedAt(),
    });
    const migrations = scratch();
    await generate([accounts], migrations, 'create accounts');
    const { db } = await start([accounts], {
      path: ':memory:',
      migrations,
    });
    const first = await db.from(accounts).insert({
      email: 'ada@example.com',
      name: 'Ada',
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });

    const second = await db
      .from(accounts)
      .upsert(
        { email: 'ada@example.com', name: 'Ada L.' },
        { conflict: ['email'] },
      );

    expect(second).toMatchObject({ id: first.id, name: 'Ada L.' });
    expect(second.updatedAt.getTime()).toBeGreaterThan(
      first.updatedAt.getTime(),
    );
  });

  it('inserts every row or none, however many statements it takes', async () => {
    const notes = table('notes', {
      id: id(),
      body: text().default('empty'),
      rank: integer().default(0),
    });
    const migrations = scratch();
    await generate([notes], migrations, 'create notes');
    const { db } = await start([notes], {
      path: ':memory:',
      migrations,
    });

    expect(await db.from(notes).insertMany([])).toEqual([]);
    const empty = await db.from(notes).insertMany([{}, {}, {}]);
    expect(empty.map((note) => note.id)).toEqual([1, 2, 3]);

    const many = await db
      .from(notes)
      .insertMany(
        Array.from({ length: 40_000 }, (_, rank) => ({ body: 'x', rank })),
      );
    expect(many.map((note) => note.rank)).toEqual(
      Array.from({ length: 40_000 }, (_, rank) => rank),
    );

    await expect(
      db
        .from(notes)
        .insertMany([{ body: 'kept?' }, { id: 1, body: 'duplicate id' }]),
    ).rejects.toThrow();
    expect(await db.from(notes).exists({ body: 'kept?' })).toBe(false);
  });

  it('holds numbers too large for a number', async () => {
    const totals = table('totals', {
      id: id(),
      big: bigint(),
      amount: decimal(18, 2),
    });
    const migrations = scratch();
    await generate([totals], migrations, 'create totals');
    const { db } = await start([totals], { path: ':memory:', migrations });
    const rows = [
      { id: 1, big: 5n, amount: '1.50' },
      { id: 2, big: 2n ** 63n - 1n, amount: '9999999999999999.99' },
      { id: 3, big: -(2n ** 63n), amount: '-9999999999999999.99' },
    ];

    expect(await db.from(totals).insertMany(rows)).toEqual(rows);
    expect(
      await db.from(totals).update({ id: gt(0) }, { big: 2n ** 60n }),
    ).toMatchObject([
      { big: 2n ** 60n },
      { big: 2n ** 60n },
      { big: 2n ** 60n },
    ]);
    const all = db.from(totals);
    const byAmount = { orderBy: { amount: 'asc' } } as const;
    const sorted = [{ id: 3 }, { id: 1 }, { id: 2, amount: rows[1].amount }];
    expect(await all.find(byAmount)).toMatchObject(sorted);
    expect(await all.find(byAmount)).toMatchObject(sorted);
    let streamed = 0n;
    for await (const { big } of all.stream()) {
      streamed += big;
    }
    expect(streamed).toBe(3n * 2n ** 60n);
    expect(
      await db.many(
        sql`select id, big, big > 0 as positive from totals limit 1`,
      ),
    ).toEqual([{ id: 1, big: 2n ** 60n, positive: 1 }]);
  });

  it('upserts many rows, whatever their columns, with the later of two winning', async () => {
    const accounts = table('accounts', {
      id: uuid().primaryKey().defaultFn(randomUUID),
      email: text().unique(),
      name: text().default('unnamed'),
      visits: bigint().default(0n),
      updatedAt: updatedAt(),
    });
    const migrations = scratch();
    await generate([accounts], migrations, 'create accounts');
    const { db } = await start([accounts], { path: ':memory:', migrations });
    const [ada] = await db
      .from(accounts)
      .insertMany([{ email: 'ada', name: 'Ada', visits: 7n }]);

    const stored = await db
      .from(accounts)
      .upsertMany(
        [
          { email: 'ada', name: 'Ada L.' },
          { email: 'bo', name: 'Bo' },
          { email: 'cy' },
          { email: 'bo', name: 'Bo B.' },
        ],
        { conflict: ['email'] },
      );

    expect(stored.map(({ email, name }) => [email, name])).toEqual([
      ['ada', 'Ada L.'],
      ['bo', 'Bo'],
      ['cy', 'unnamed'],
      ['bo', 'Bo B.'],
    ]);
    expect(stored[0]).toMatchObject({ id: ada.id, visits: 7n });
    expect(stored[3].id).toBe(stored[1].id);
    expect(
      await db.from(accounts).upsertMany([], { conflict: ['email'] }),
    ).toEqual([]);

    const many = Array.from({ length: 20_000 }, (_, index) => ({
      email: `user${index}`,
      name: 'x',
    }));
    await db.from(accounts).upsertMany(many, { conflict: ['email'] });
    await db.from(accounts).upsertMany(many, { conflict: ['email'] });
    expect(await db.from(accounts).count()).toBe(20_003);
  });

  it('inserts only the rows that conflict with none', async () => {
    const tags = table('tags', {
      id: id(),
      slug: text().unique(),
      label: text().unique(),
    });
    const migrations = scratch();
    await generate([tags], migrations, 'create tags');
    const { db } = await start([tags], { path: ':memory:', migrations });
    await db.from(tags).insert({ slug: 'soup', label: 'Soup' });

    const added = await db.from(tags).insertOrIgnore([
      { slug: 'soup', label: 'Other' },
      { slug: 'main', label: 'Main' },
      { slug: 'main', label: 'Main again' },
    ]);

    expect(added.map((tag) => tag.label)).toEqual(['Main']);
    expect(await db.from(tags).count()).toBe(2);
    await expect(
      db.from(tags).insertOrIgnore([{ slug: 'new', label: 'Soup' }], {
        conflict: ['slug'],
      }),
    ).rejects.toThrow();
  });

  it('streams rows with their relations', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const { db } = await start(tables, {
      path: ':memory:',
      migrations,
    });
    const ada = await db.from(users).insert({ email: 'ada', name: 'Ada' });
    await db.from(recipes).insertMany(
      Array.from({ length: 5 }, (_, index) => ({
        title: `Soup ${index}`,
        course: 'main' as const,
        authorId: ada.id,
      })),
    );

    const seen: unknown[] = [];
    const rows = db.from(recipes).stream({
      select: ['title'],
      where: { title: ne('Soup 3') },
      orderBy: { title: 'asc' },
      with: { author: { select: ['name'] } },
      batch: 2,
    });
    for await (const row of rows) {
      seen.push(row);
    }

    expect(seen).toEqual(
      [0, 1, 2, 4].map((index) => ({
        title: `Soup ${index}`,
        author: { name: 'Ada' },
      })),
    );

    const courses: unknown[] = [];
    for await (const row of db
      .from(recipes)
      .stream({ select: ['course'], distinct: true })) {
      courses.push(row);
    }
    expect(courses).toEqual([{ course: 'main' }]);
    await expect(
      db
        .from(recipes)
        .stream({ distinct: true, with: { author: true } })
        .next(),
    ).rejects.toThrow('distinct cannot be combined with with');
  });

  it('keeps decimals exact and filters lists', async () => {
    const accounts = table('accounts', {
      id: id(),
      balance: decimal(12, 2).default('-5.5'),
      value: array(text()).default(['a b', "it's", '', 'null', '{"x",\\}']),
      big: array(bigint()).default([]),
      flags: array(boolean()).default([true, false]),
      rates: array(real()).default([0.5]),
    });
    const migrations = scratch();
    await generate([accounts], migrations, 'create accounts');
    const { db, logs } = await start([accounts], {
      path: ':memory:',
      migrations,
    });
    expect(differences(logs)).toEqual([]);

    const repository = db.from(accounts);
    const first = await repository.insert({});
    expect(first).toEqual({
      id: 1,
      balance: '-5.50',
      value: ['a b', "it's", '', 'null', '{"x",\\}'],
      big: [],
      flags: [true, false],
      rates: [0.5],
    });
    await repository.insertMany([
      { balance: '9999999999.99', value: ['a', 'b'], big: [2n ** 60n] },
      { balance: '0.1', value: ['b', 'c'], big: [1n, 2n] },
      { balance: '10', value: [] },
    ]);
    const ids = async (where: Where<typeof accounts>): Promise<number[]> =>
      (await repository.find({ where, orderBy: { balance: 'asc' } })).map(
        (row) => row.id,
      );

    expect(await ids({})).toEqual([1, 3, 4, 2]);
    expect(await ids({ balance: gt('9.99') })).toEqual([4, 2]);
    expect(await ids({ balance: '10.00' })).toEqual([4]);
    expect(await ids({ value: contains(['b']) })).toEqual([3, 2]);
    expect(await ids({ value: contains(['b', 'c']) })).toEqual([3]);
    expect(await ids({ value: overlaps(['a', 'c']) })).toEqual([3, 2]);
    expect(await ids({ big: contains([2n ** 60n]) })).toEqual([2]);
    expect(await ids({ value: ['a', 'b'] })).toEqual([2]);

    expect(
      await repository.increment({ id: anyOf([1, 3]) }, { balance: '0.25' }),
    ).toMatchObject([{ balance: '-5.25' }, { balance: '0.35' }]);
    expect(
      await repository.aggregate({
        where: { balance: lt('11') },
        select: {
          total: sum('balance'),
          mean: avg('balance'),
          most: max('balance'),
        },
      }),
    ).toEqual([{ total: '5.10', mean: 1.7, most: '10.00' }]);
    const grouped = async (
      having:
        | { total: ReturnType<typeof gt<string>> }
        | { mean: ReturnType<typeof lt<number>> },
    ): Promise<unknown> =>
      repository.aggregate({
        groupBy: ['id'],
        select: { total: sum('balance'), mean: avg('balance') },
        having,
        orderBy: { id: 'asc' },
      });
    expect(await grouped({ total: gt('0.35') })).toMatchObject([
      { id: 2 },
      { id: 4 },
    ]);
    expect(await grouped({ total: gt('123456789012.00') })).toEqual([]);
    expect(await grouped({ mean: lt(5) })).toMatchObject([
      { id: 1 },
      { id: 3 },
    ]);
    expect(
      await repository.aggregate({
        groupBy: ['value'],
        select: { rows: count() },
        having: { value: contains(['c']) },
      }),
    ).toEqual([{ value: ['b', 'c'], rows: 1 }]);
    const page = await repository.page({
      orderBy: { balance: 'desc' },
      limit: 2,
    });
    const rest = await repository.page({
      orderBy: { balance: 'desc' },
      limit: 2,
      after: page.next,
    });
    expect([...page.items, ...rest.items].map((row) => row.id)).toEqual([
      2, 4, 3, 1,
    ]);
    await expect(repository.insert({ balance: '1.005' })).rejects.toThrow(
      '1.005 has more than 2 decimal places',
    );
  });

  it('holds rows to checks, and changes them with migrations', async () => {
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the table's type follows from its columns.
    const stock = (least: number) =>
      table(
        'stock',
        { count: integer(), note: text().default('') },
        {
          checks: (c) => [
            check(
              'enough',
              `${c.count.sql} >= ${least} and ${c.note.sql} <> ')('`,
            ),
          ],
        },
      );
    const migrations = scratch();
    await generate([stock(1)], migrations, 'create stock');
    const changed = await generate([stock(0)], migrations, 'allow empty stock');
    expect(changed).toMatch(/WARNING: check stock_enough_\w{8}_check is added/);
    const { db, logs } = await start([stock(0)], {
      path: ':memory:',
      migrations,
    });
    expect(differences(logs)).toEqual([]);

    await db.from(stock(0)).insert({ count: 0 });
    await expect(db.from(stock(0)).insert({ count: -1 })).rejects.toThrow(
      /check constraint/i,
    );
    await db.from(stock(0)).delete({ count: 0 });
    await db.rollback();
    await expect(db.schemaChanges([stock(1)])).resolves.toEqual([]);
    await expect(db.from(stock(1)).insert({ count: 0 })).rejects.toThrow(
      /check constraint/i,
    );
  });

  it('filters by related rows, reads distinct rows and filters groups', async () => {
    const people = table('people', { id: id(), name: text() });
    const postTable = table('posts', {
      id: id(),
      title: text(),
      authorId: integer().nullable(),
      parentId: integer().nullable(),
    });
    const notes = table('notes', {
      id: id(),
      postId: integer(),
      kind: text().nullable(),
    });
    const { posts } = relations(
      { posts: postTable, people, notes },
      {
        posts: (r) => ({
          author: r.one('people', 'authorId'),
          parent: r.one('posts', 'parentId'),
          notes: r.many('notes', 'postId'),
        }),
      },
    );
    const migrations = scratch();
    await generate([people, posts, notes], migrations, 'create posts');
    const { db } = await start([people, posts, notes], {
      path: ':memory:',
      migrations,
    });
    await db.from(people).insertMany([{ name: 'Ada' }, { name: 'Bo' }]);
    await db
      .from(posts)
      .insertMany([
        { title: 'One', authorId: 1 },
        { title: 'Two', authorId: 2, parentId: 1 },
        { title: 'Three', authorId: 2, parentId: 2 },
        { title: 'Four' },
      ]);
    await db.from(notes).insertMany([
      { postId: 1, kind: 'good' },
      { postId: 2, kind: 'good' },
      { postId: 2, kind: null },
      { postId: 3, kind: 'bad' },
    ]);
    const titles = async (where: Where<typeof posts>): Promise<string[]> =>
      (await db.from(posts).find({ where, orderBy: { id: 'asc' } })).map(
        ({ title }) => title,
      );

    expect(await titles({ author: { name: 'Bo' } })).toEqual(['Two', 'Three']);
    expect(await titles({ not: { author: {} } })).toEqual(['Four']);
    expect(await titles({ parent: { author: { name: 'Bo' } } })).toEqual([
      'Three',
    ]);
    expect(await titles({ notes: { some: { kind: 'good' } } })).toEqual([
      'One',
      'Two',
    ]);
    expect(await titles({ notes: { none: { kind: 'good' } } })).toEqual([
      'Three',
      'Four',
    ]);
    expect(await titles({ notes: { every: { kind: 'good' } } })).toEqual([
      'One',
      'Four',
    ]);

    expect(
      await db.from(posts).find({
        select: ['authorId'],
        distinct: true,
        where: { authorId: ne(null) },
        orderBy: { authorId: 'asc' },
      }),
    ).toEqual([{ authorId: 1 }, { authorId: 2 }]);
    expect(
      await db.from(notes).aggregate({
        groupBy: ['kind'],
        select: { notes: count(), posts: countDistinct('postId') },
        having: { notes: gt(1), kind: ne(null) },
      }),
    ).toEqual([{ kind: 'good', notes: 2, posts: 2 }]);

    await db
      .from(posts)
      .update({ notes: { some: { kind: 'bad' } } }, { title: 'Fixed' });
    expect(await titles({})).toEqual(['One', 'Two', 'Fixed', 'Four']);
    expect(
      await db.from(posts).delete({ parent: { author: { name: 'Bo' } } }),
    ).toBe(1);
    expect(await titles({})).toEqual(['One', 'Two', 'Four']);
  });

  it('loads and filters by rows linked through another table', async () => {
    const courses = table('courses', { id: id(), title: text() });
    const studentTable = table('students', {
      id: uuid().primaryKey(),
      name: text(),
    });

    const { places, students } = relations(
      {
        places: table(
          'places',
          { studentId: uuid(), courseId: integer() },
          { primaryKey: (c) => [c.studentId, c.courseId] },
        ),
        students: studentTable,
        courses,
      },
      {
        places: (r) => ({
          student: r.one('students', 'studentId', { onDelete: 'cascade' }),
          course: r.one('courses', 'courseId', { onDelete: 'cascade' }),
        }),
        students: (r) => ({
          courses: r.manyToMany('courses', 'places', {
            from: 'studentId',
            to: 'courseId',
          }),
        }),
      },
    );
    const migrations = scratch();
    await generate([courses, students, places], migrations, 'create courses');
    const { db } = await start([courses, students, places], {
      path: ':memory:',
      migrations,
    });
    const [ada, bo, cy] = [randomUUID(), randomUUID(), randomUUID()];
    await db.from(students).insertMany([
      { id: ada, name: 'Ada' },
      { id: bo, name: 'Bo' },
      { id: cy, name: 'Cy' },
    ]);
    await db
      .from(courses)
      .insertMany([{ title: 'Art' }, { title: 'Biology' }, { title: 'Chess' }]);
    await db.from(places).insertMany([
      { studentId: ada, courseId: 1 },
      { studentId: ada, courseId: 3 },
      { studentId: bo, courseId: 1 },
    ]);

    expect(
      await db.from(students).find({
        select: ['name'],
        orderBy: { name: 'asc' },
        with: {
          courses: { select: ['title'], orderBy: { title: 'desc' } },
        },
      }),
    ).toEqual([
      { name: 'Ada', courses: [{ title: 'Chess' }, { title: 'Art' }] },
      { name: 'Bo', courses: [{ title: 'Art' }] },
      { name: 'Cy', courses: [] },
    ]);
    const names = async (where: Where<typeof students>): Promise<string[]> =>
      (await db.from(students).find({ where, orderBy: { name: 'asc' } })).map(
        ({ name }) => name,
      );
    expect(await names({ courses: { some: { title: 'Art' } } })).toEqual([
      'Ada',
      'Bo',
    ]);
    expect(await names({ courses: { none: { title: 'Chess' } } })).toEqual([
      'Bo',
      'Cy',
    ]);
    expect(await names({ courses: { every: { title: 'Art' } } })).toEqual([
      'Bo',
      'Cy',
    ]);
  });

  it('loads relations of relations, choosing columns, rows and order', async () => {
    const people = table('people', { id: id(), name: text() });
    const noteTable = table('notes', {
      id: id(),
      postId: integer(),
      writerId: integer().nullable(),
      body: text(),
      rank: integer(),
    });
    const postTable = table('posts', {
      id: id(),
      title: text(),
      authorId: integer(),
    });

    const { notes, posts } = relations(
      { notes: noteTable, posts: postTable, people },
      {
        notes: (r) => ({
          writer: r.one('people', 'writerId'),
          post: r.one('posts', 'postId'),
        }),
        posts: (r) => ({
          author: r.one('people', 'authorId'),
          notes: r.many('notes', 'postId'),
        }),
      },
    );
    const migrations = scratch();
    await generate([people, posts, notes], migrations, 'create posts');
    const { db } = await start([people, posts, notes], {
      path: ':memory:',
      migrations,
    });
    await db.from(people).insertMany([{ name: 'Ada' }, { name: 'Bo' }]);
    await db.from(posts).insertMany([
      { title: 'One', authorId: 1 },
      { title: 'Two', authorId: 2 },
    ]);
    await db.from(notes).insertMany([
      { postId: 1, writerId: 2, body: 'b', rank: 2 },
      { postId: 1, writerId: null, body: 'a', rank: 1 },
      { postId: 1, writerId: 1, body: 'hidden', rank: 0 },
    ]);

    const found = await db.from(posts).find({
      select: ['title'],
      orderBy: { id: 'asc' },
      with: {
        author: { select: ['name'] },
        notes: {
          select: ['body'],
          where: { rank: gte(1) },
          orderBy: { rank: 'asc' },
          with: { writer: true },
        },
      },
    });

    expect(found).toEqual([
      {
        title: 'One',
        author: { name: 'Ada' },
        notes: [
          { body: 'a', writer: null },
          { body: 'b', writer: { id: 2, name: 'Bo' } },
        ],
      },
      { title: 'Two', author: { name: 'Bo' }, notes: [] },
    ]);
  });

  it('takes forUpdate in a transaction, which already keeps other writers out', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const { db } = await start(tables, {
      path: ':memory:',
      migrations,
    });
    await db.from(users).insert({ email: 'ada', name: 'Ada' });
    const claim = (): Promise<unknown> =>
      db.from(users).findOne({}, { forUpdate: 'skip locked' });

    await expect(claim()).rejects.toThrow('needs a transaction()');
    expect(await db.transaction(claim)).toMatchObject({ name: 'Ada' });
  });

  it('pages, aggregates, increments and filters with sql', async () => {
    const migrations = scratch();
    await generate(tables, migrations, 'create recipes');
    const { db } = await start(tables, { path: ':memory:', migrations });

    const authors = await db.from(users).insertMany([
      { email: 'ada@example.com', name: 'Ada' },
      { email: 'bo@example.com', name: 'Bo' },
    ]);
    const [ada, bo] = authors.map((author) => author.id);
    await db.from(recipes).insertMany(
      Array.from({ length: 7 }, (_, index) => ({
        title: `Recipe ${index}`,
        course: index % 2 === 0 ? ('main' as const) : ('dessert' as const),
        authorId: index < 5 ? ada : bo,
        servings: index + 1,
        views: 10n,
      })),
    );

    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await db.from(recipes).page({
        select: ['title'],
        orderBy: { servings: 'desc' },
        limit: 3,
        after,
      });
      seen.push(...page.items.map((recipe) => recipe.title));
      after = page.next;
    } while (after !== undefined);
    expect(seen).toEqual([6, 5, 4, 3, 2, 1, 0].map((n) => `Recipe ${n}`));

    const byAuthor = await db.from(recipes).aggregate({
      groupBy: ['authorId'],
      select: {
        recipes: count(),
        servings: sum('servings'),
        views: sum('views'),
        average: avg('servings'),
        most: max('servings'),
        rated: count('rating'),
      },
      orderBy: { authorId: 'asc' },
    });
    expect(byAuthor).toEqual([
      {
        authorId: ada,
        recipes: 5,
        servings: 15,
        views: 50n,
        average: 3,
        most: 5,
        rated: 0,
      },
      {
        authorId: bo,
        recipes: 2,
        servings: 13,
        views: 20n,
        average: 6.5,
        most: 7,
        rated: 0,
      },
    ]);
    const [none] = await db.from(recipes).aggregate({
      where: { course: 'starter' },
      select: {
        recipes: count(),
        servings: sum('servings'),
        least: min('servings'),
      },
    });
    expect(none).toEqual({ recipes: 0, servings: null, least: null });

    const [bumped] = await db
      .from(recipes)
      .increment({ title: 'Recipe 0' }, { servings: 10, views: -3n });
    expect(bumped).toMatchObject({ servings: 11, views: 7n });

    const long = await db.from(recipes).find({
      select: ['title'],
      where: { sql: sql`${sql.identifier('servings')} > ${6}` },
      orderBy: { title: 'asc' },
    });
    expect(long).toEqual([{ title: 'Recipe 0' }, { title: 'Recipe 6' }]);
  });

  it('keeps the audit log with the change it records', async () => {
    const audited = [...tables, auditTable];
    const migrations = scratch();
    await generate(audited, migrations, 'create audit log');
    const { db, logs } = await start(audited, {
      path: ':memory:',
      migrations,
    });
    expect(differences(logs)).toEqual([]);
    const app = createApplication({
      providers: [
        provideConfigValues({ logging: { level: 'silent' } }),
        provideAudit(() => auditStore(db)),
      ],
    });
    apps.push(app);
    await app.start();
    const create = async (name: string, id: string): Promise<void> =>
      runInInjectionContext(app.injector, () =>
        db.transaction(async () => {
          await db.from(users).insert({ email: name, name });
          await audit('user.created', {
            target: { type: 'user', id },
            details: { name },
          });
          if (name === 'Bo') {
            throw new Error('undone');
          }
        }),
      );

    await withActor({ id: 'root', kind: 'job' }, () => create('Ada', '1'));
    await expect(create('Bo', '2')).rejects.toThrow('undone');

    expect(await db.from(auditTable).find()).toEqual([
      {
        id: expect.any(String),
        at: expect.any(Date),
        action: 'user.created',
        actorId: 'root',
        actorKind: 'job',
        targetType: 'user',
        targetId: '1',
        details: { name: 'Ada' },
        requestId: null,
      },
    ]);
  });
});
