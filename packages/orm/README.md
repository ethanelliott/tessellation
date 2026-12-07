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
  authorId: integer().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

export const recipes = relations(recipeTable, (r) => ({
  author: r.one(users, 'authorId'),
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
`onUpdate(fn)`, `primaryKey()`, `unique()`, `index()`, `references()`.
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
with the tables `--schema` exports, and writes the next numbered `.sql` file,
with a warning comment for anything that drops data. Read it before it ships:
a renamed column shows up as a drop and an add. `check` exits 1 when a
migration is missing, for CI.

PostgreSQL migrations are built in PGlite (install `@electric-sql/pglite` and
`@electric-sql/pglite-socket`), or with `--url`, in a temporary schema of a
scratch database. SQLite migrations are built in memory; changes SQLite cannot
make in place rebuild the table and keep its rows.

Pass the tables to `provideDatabase({ tables })` to compare them with the
database after migrations run on start. Differences are logged at warn, or fail
the start with `checkSchema: fail`.
