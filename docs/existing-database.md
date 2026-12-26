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
export const users = table(
  'user',
  {
    id: uuid().primaryKey().defaultSql('gen_random_uuid()'),
    email: text().unique(),
    displayName: text().nullable(),
    createdAt: createdAt(),
  },
  { casing: 'preserve' },
);

export const posts = relations(
  table(
    'post',
    { id: id(), title: text(), authorId: uuid().nullable() },
    { casing: 'preserve' },
  ),
  (r) => ({ author: r.one(users, 'authorId', { onDelete: 'cascade' }) }),
);
```

Tables and columns that you leave out are treated differently:

- A **table** you leave out is ignored, such as the old ORM's own table of
  migrations.
- A **column** you leave out of a table is dropped, with its data. Define every
  column you want to keep.

## 2. Write the existing schema as the first migration

It has to build the old schema in an empty database, for tests and new
environments, and do nothing in the one that has it. Start from what `pg_dump`
writes, without its settings and the schema's name:

```sh
pg_dump --schema-only --no-owner --no-privileges "$DATABASE_URL" |
  sed -E '/^(SET|SELECT pg_catalog|\\|--)/d; /^$/d; s/public\.//g'
```

Put that in a module that looks for one of the tables first:

```ts
// migrations/0001_existing.ts
import type { MigrationContext } from '@tessellation/postgres';

export async function up(db: MigrationContext): Promise<void> {
  const [{ exists }] = await db.query(
    `select to_regclass('"user"') is not null as exists`,
  );
  if (exists !== true) {
    await db.query(schema);
  }
}

const schema = String.raw`
CREATE TABLE "user" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ...
`;
```

Keep the names of the constraints and indexes. They don't have to be the ones
Tessellation gives, since a comparison ignores them.

It has no `down`, so a rollback stops before it would drop your tables.

## 3. Generate the difference

```sh
bun tessellation-postgres generate adopt --schema src/schema.ts
```

This builds the first migration in a scratch database and writes a second one
with what is left. If the schema needs an extension that PGlite doesn't have,
name an empty database with `--url`. Read the file before you apply it. These
changes are usual:

| In the database               | In the migration                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `character varying`           | Becomes `text`, without its limit.                                                                                                                                       |
| An enum type                  | Becomes `text`, for `oneOf()`. The type itself stays.                                                                                                                    |
| `serial`                      | Becomes an identity column for `id()`, which goes on from the highest key.                                                                                               |
| `timestamp without time zone` | Becomes `timestamp with time zone`. See below.                                                                                                                           |
| A default that isn't defined  | Is dropped. Keep it with `default()`, `defaultNow()` or [`defaultSql()`](../packages/orm#tables), above all while the old version of the application still inserts rows. |

**Check how times are converted.** A `timestamp without time zone` doesn't say
which zone it is in. The conversion has to: `using "createdAt" at time zone 'UTC'`
if the times are in UTC. A plain `"createdAt"::timestamp with time zone` takes
them for the time zone of the connection, so they are only right if that is the
zone they were written in.

Changing a column's type can rewrite the table, and locks it meanwhile. On a
large table, plan for that.

## 4. Apply both

`tessellation-postgres migrate` applies them, as does the application when it
starts. The first finds the tables and is only recorded; the second changes
them.

```sh
bun tessellation-postgres migrate
bun tessellation-postgres check --schema src/schema.ts
```

Turn the old ORM's migrations off from then on, so that only one tool changes
the schema.

## Later migrations

`generate` works as for any other database, with one exception. When you remove
the `unique()` of a column that came with the old schema, it writes
`drop index`, which PostgreSQL refuses for a constraint. Change that line to
`alter table … drop constraint` with the same name. The same goes for replacing a
primary key: put its old name in the `drop constraint` that `generate` writes.
