# @tessellation/orm

Tables defined in TypeScript, with typed rows, queries and relations, and
migrations generated from the definitions. It runs on
[`@tessellation/postgres`](../postgres) or [`@tessellation/sqlite`](../sqlite)
through their `Database`, so its queries join the ambient transaction and are
traced like any other. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/orm @tessellation/postgres
```

## Tables

```ts
import {
  createdAt,
  id,
  integer,
  json,
  relations,
  table,
  text,
  uuid,
  type Insert,
  type Row,
} from '@tessellation/orm';

export const users = table('users', {
  id: id(),
  email: text().unique(),
  name: text(),
});

const recipeTable = table('recipes', {
  id: uuid().primaryKey().defaultFn(randomUUID),
  name: text(),
  servings: integer().default(2),
  tags: json<string[]>().default([]),
  authorId: integer(),
  editorId: integer().nullable(),
  createdAt: createdAt(),
});

export const recipes = relations(recipeTable, (r) => ({
  author: r.one(users, 'authorId', { onDelete: 'cascade' }),
  editor: r.one(users, 'editorId', { onDelete: 'set null' }),
}));

export type Recipe = Row<typeof recipes>;
export type NewRecipe = Insert<typeof recipes>;
```

`Row` is a row as read, `Insert` leaves out what has a default or may be null,
and `Update` makes every column optional. Keys become `snake_case` column
names; `.named()` overrides one, and `casing: 'preserve'` a table.

| Column                       | PostgreSQL                 | SQLite                | TypeScript   |
| ---------------------------- | -------------------------- | --------------------- | ------------ |
| `id()`                       | `integer` identity         | `integer primary key` | `number`     |
| `integer()`                  | `integer`                  | `integer`             | `number`     |
| `bigint()`                   | `bigint`                   | `integer`             | `bigint`     |
| `real()`                     | `double precision`         | `real`                | `number`     |
| `text()`, `oneOf([...])`     | `text`                     | `text`                | `string`     |
| `uuid()`                     | `uuid`                     | `text`                | `string`     |
| `boolean()`                  | `boolean`                  | `integer`, 0 or 1     | `boolean`    |
| `timestamp()`, `createdAt()` | `timestamp with time zone` | `text`, ISO 8601      | `Date`       |
| `date()`                     | `date`                     | `text`                | `YYYY-MM-DD` |
| `json<T>()`                  | `jsonb`                    | `text`                | `T`          |
| `bytes()`                    | `bytea`                    | `blob`                | `Uint8Array` |

Modifiers: `nullable()`, `default(value)`, `defaultNow()`, `defaultFn(fn)`,
`onUpdate(fn)`, `primaryKey()`, `unique()`, `index()`.
`updatedAt()` is a timestamp set on insert and on every update through the
ORM. Indexes and primary keys over several columns go in the third argument:

```ts
table(
  'memberships',
  { userId: integer(), teamId: integer() },
  {
    primaryKey: (c) => [c.userId, c.teamId],
    indexes: (c) => [index(c.teamId)],
  },
);
```

## Relations and foreign keys

`relations(table, (r) => ({ ... }))` returns the table with its relations
attached; export that, not the bare table. A relation is both how `with`
loads rows and where the schema's foreign keys come from:

- `r.one(target, from)` points this table's `from` column at the target's
  primary key, and adds that foreign key to the schema. `onDelete` is
  `'cascade'`, `'set null'`, `'restrict'` or `'no action'` (the default);
  `foreignKey: false` keeps the relation for `with` but adds no constraint.
  `r.one(target, from, to)` names the target column, for a unique column or a
  table without a single primary key.
- `r.many(target, to)` is the other side: rows of the target whose `to` column
  holds this table's primary key. It adds nothing to the schema, since the
  `r.one()` on the target already does.

Declaring foreign keys here rather than on the column means a table can point
at one defined later, or at itself, without a callback, and the keys are
typed by both tables.

## Type checking

Every string that names a column or relation is a union of the real names, so
editors complete it and a renamed or removed column is a type error at each
use:

- `r.one()` and `r.many()` take only keys whose values fit the other side:
  `r.one(users, 'authorName')` fails when `users` has an integer primary key,
  and a table with a composite primary key needs `to`.
- `where`, `orderBy`, `conflict` and `with` take only the table's columns and
  relations, and each `where` value must match its column: no `null` on a
  column that isn't nullable, no `like` on a number.
- `insert` requires every column without a default, `update` refuses unknown
  ones, and rows loaded through `with` are typed by the relation, null where
  the key is nullable.

## Queries

```ts
const db = inject(Database);

const recent = await db.from(recipes).find({
  where: {
    authorId,
    servings: gte(2),
    or: [{ name: ilike('%soup%') }, { servings: gt(4) }],
  },
  orderBy: { createdAt: 'desc' },
  limit: 20,
  with: { author: true },
});
recent[0]?.author.name;

const recipe = await db.from(recipes).insert({ name: 'Soup', authorId });
await db.from(recipes).update({ id: recipe.id }, { servings: 4 });
await db.from(users).upsert({ email, name }, { conflict: ['email'] });
await db.from(recipes).delete({ id: recipe.id });
```

A value in `where` matches by equality, `null` by `is null`. The operators are
`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between`, `anyOf`, `like` and `ilike`,
combined with `and`, `or` and `not`. `findOne`, `count`, `exists` and
`insertMany` round it out. `update` and `delete` refuse an empty `where`.

`with` loads each relation in one more query, typed in the result: `r.one()`
is the row, or null when the key is nullable, and `r.many()` an array.

## Migrations

Each database package has a command that writes the migration from the
schema its existing migrations produce to the one the tables define:

```sh
bun tessellation-postgres generate add_recipe_tags --schema src/schema.ts --migrations migrations
bun tessellation-sqlite check --schema src/schema.ts --migrations migrations
```

`generate` applies the existing migrations to a scratch database, compares it
with the tables `--schema` exports, and writes the next numbered module, with
an `up` that makes the change and a `down` that reverses it:

```ts
// Generated from the table definitions. Review it before it is applied.

import type { MigrationContext } from '@tessellation/postgres';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(
    `alter table "recipes" add column "tags" jsonb not null default '[]'`,
  );
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(`alter table "recipes" drop column "tags"`);
}
```

Anything that drops data gets a `// WARNING` line. Read the file before it
ships: a renamed column shows up as a drop and an add, and can be rewritten as
a rename. It is an ordinary module, so it can be edited, or written by hand.
`check` exits 1 when a migration is missing, for CI.

`rollback --database <url or path>` runs the newest migration's `down` and
forgets it; `--steps` rolls back more than one. It refuses a migration whose
file changed after it was applied or that has no `down`. `.sql` migrations
still work and are forward only.

PostgreSQL migrations are built in PGlite (install `@electric-sql/pglite` and
`@electric-sql/pglite-socket`), or with `--url`, in a temporary schema of a
scratch database. SQLite migrations are built in memory; changes SQLite cannot
make in place rebuild the table and keep its rows.

Pass the tables to `provideDatabase({ tables })` to compare them with the
database after migrations run on start. Differences are logged at warn, or fail
the start with `checkSchema: fail`.
