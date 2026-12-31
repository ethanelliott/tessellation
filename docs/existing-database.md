# Adopting an existing database

An application can move to Tessellation and keep the PostgreSQL database that
another ORM made, with its rows. You describe the tables, write a first
migration that is the schema as it stands, and `generate` writes the rest: the
differences between the two.

Try all of this on a copy of the database first.

## 1. Describe the tables

Define the tables the application uses, with the names they have.
`casing: 'preserve'` keeps a table's column names as you write the keys, and
`.named()` names one column:

```ts
// src/schema.ts
export const { users, posts } = relations(
  {
    users: table(
      'user',
      {
        id: uuid().primaryKey().defaultSql('gen_random_uuid()'),
        email: text().unique(),
        displayName: text().nullable(),
        createdAt: createdAt(),
      },
      { casing: 'preserve' },
    ),
    posts: table(
      'post',
      { id: id(), title: text(), authorId: uuid().nullable() },
      { casing: 'preserve' },
    ),
  },
  {
    posts: (r) => ({
      author: r.one('users', 'authorId', { onDelete: 'cascade' }),
    }),
  },
);
```

Tables and columns that you leave out are treated differently:

- A **table** you leave out is ignored, such as the old ORM's own table of
  migrations.
- A **column** you leave out of a table is dropped, with its data. Define every
  column you want to keep.

## 2. Write the existing schema as the first migration

It has to build the old schema in an empty database, for tests and new
environments, and do nothing in the one that has it. `generate --baseline` writes
it from the database, which it only reads:

```sh
pnpm add -D @tessellation/cli @electric-sql/pglite @electric-sql/pglite-socket
pnpm exec tessellation db generate existing --baseline \
  --url postgres://localhost/app_copy
```

```ts
// migrations/0001_existing.ts
export async function up(db: MigrationContext): Promise<void> {
  const [found] = await db.query(
    `select to_regclass('"post"') is not null as exists`,
  );
  if (found?.exists === true) {
    return;
  }
  await db.query(`create extension if not exists "uuid-ossp"`);
  await db.query(`create table "post" (
      "id" integer default nextval('post_id_seq'::regclass) not null,
      ...
```

- It has the tables that `src/schema.ts` exports, or another module with `--schema`,
  with the names of their constraints and indexes, and the sequences, enums, domains
  and extensions they use.
- It leaves out the other tables, such as the old ORM's record of migrations, and
  prints their names.
- It builds the result in PGlite and compares it with the original. A warning
  names each difference.
- Triggers, row security, functions, partitions and foreign keys to tables that
  you left out aren't written. A warning names each of these too, so that you can
  add what an empty database needs.

It has no `down`, so a rollback stops before it would drop your tables.

## 3. Generate the difference

```sh
pnpm exec tessellation db generate adopt
```

This builds the first migration in a scratch database and writes a second one
with what is left. PGlite has most of the extensions that come with PostgreSQL. If
the schema needs another, name an empty database with `--url`. Read the file before
you apply it. These changes are usual:

| In the database               | In the migration                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `character varying`           | Becomes `text`, without its limit.                                                                                                                                       |
| An enum type                  | Becomes `text`, for `oneOf()`. The type itself stays.                                                                                                                    |
| `serial`                      | Becomes an identity column for `id()`, which goes on from the highest key.                                                                                               |
| `timestamp without time zone` | Becomes `timestamp with time zone`. See below for how to keep it.                                                                                                        |
| `real`                        | Becomes `double precision`, with the numbers as they were shown. See below for how to keep it.                                                                           |
| `smallint`                    | Becomes `integer`. See below for how to keep it.                                                                                                                         |
| A default that isn't defined  | Is dropped. Keep it with `default()`, `defaultNow()` or [`defaultSql()`](../packages/orm#tables), above all while the old version of the application still inserts rows. |

**Check how times are converted.** A `timestamp without time zone` doesn't say
which zone it is in, so `generate` takes the times for UTC, with
`using "createdAt" at time zone 'UTC'`. If the old application stored them in
another zone, put that one there.

Changing a column's type can rewrite the table, and locks it meanwhile. On a
large table, plan for that.

**Keep a type for now** where you want to adopt the tables unchanged and convert
them later. `timeZone: false` keeps a `timestamp without time zone`, whose times
are then read and written as UTC. It isn't for times that were stored in another
zone:

```ts
createdAt: createdAt({ timeZone: false }),
startsAt: timestamp({ timeZone: false }),
```

`size` does the same for numbers: it keeps a `real`, which has 4 bytes, and a
`smallint`, which has 2:

```ts
weight: real({ size: 4 }),
age: integer({ size: 2 }),
```

Remove the option when the old application is gone, and `generate` writes the
conversion.

## 4. Apply both

`tessellation db migrate` applies them, as does the application when it
starts. The first finds the tables and is only recorded; the second changes
them.

```sh
pnpm exec tessellation db migrate
pnpm exec tessellation db check
pnpm exec tessellation db check --database postgres://localhost/app_copy
```

The first `check` says whether the migrations make your tables, and the second
whether the database has them now.

Turn the old ORM's migrations off from then on, so that only one tool changes
the schema.

**Going back to the old application** after a migration that changes a column's
type takes a [`rollback`](../packages/orm#migrations) of that migration, before
you start it. This matters most with TypeORM's `synchronize`: it finds the
types changed, and drops the columns and their values to make them anew.

## Later migrations

`generate` works as for any other database, with one exception. When you remove
the `unique()` of a column that came with the old schema, it writes
`drop index`, which PostgreSQL refuses for a constraint. Change that line to
`alter table … drop constraint` with the same name. The same goes for replacing a
primary key: put its old name in the `drop constraint` that `generate` writes.
