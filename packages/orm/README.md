# @tessellation/orm

Tables defined in TypeScript, with typed rows, queries and relations, and
migrations generated from the definitions. It runs on
[`@tessellation/postgres`](../postgres), [`@tessellation/sqlite`](../sqlite) or
[`@tessellation/oracle`](../oracle) through their `Database`, so its queries join the
ambient transaction and are traced like any other. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/orm @tessellation/postgres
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

export const { users, recipes } = relations(
  {
    users: table('users', {
      id: id(),
      email: text().unique(),
      name: text(),
    }),
    recipes: table('recipes', {
      id: uuid().primaryKey().defaultFn(randomUUID),
      name: text(),
      servings: integer().default(2),
      tags: json<string[]>().default([]),
      authorId: integer(),
      editorId: integer().nullable(),
      createdAt: createdAt(),
    }),
  },
  {
    users: (r) => ({ recipes: r.many('recipes', 'authorId') }),
    recipes: (r) => ({
      author: r.one('users', 'authorId', { onDelete: 'cascade' }),
      editor: r.one('users', 'editorId', { onDelete: 'set null' }),
    }),
  },
);

export type Recipe = Row<typeof recipes>;
export type NewRecipe = Insert<typeof recipes>;
```

`Row` is a row as read, `Insert` leaves out what has a default or may be null,
and `Update` makes every column optional. A table without
[relations](#relations-and-foreign-keys) needs only `table()`.
`Loaded<typeof recipes, { author: true }>` is a row with its relations, as
`with: { author: true }` loads it. Keys become `snake_case` column names; `.named()`
overrides one, and `casing: 'preserve'` a table.

| Column                       | PostgreSQL                 | SQLite                   | Oracle                              | TypeScript   |
| ---------------------------- | -------------------------- | ------------------------ | ----------------------------------- | ------------ |
| `id()`                       | `integer` identity         | `integer primary key`    | `number(10)` identity               | `number`     |
| `integer()`                  | `integer`                  | `integer`                | `number(10)`                        | `number`     |
| `bigint()`                   | `bigint`                   | `integer`                | `number(19)`                        | `bigint`     |
| `real()`                     | `double precision`         | `real`                   | `binary_double`                     | `number`     |
| `text()`, `oneOf([...])`     | `text`                     | `text`                   | `varchar2(4000)`, or `clob`         | `string`     |
| `uuid()`                     | `uuid`                     | `text`                   | `varchar2(36)`                      | `string`     |
| `boolean()`                  | `boolean`                  | `integer`, 0 or 1        | `boolean`                           | `boolean`    |
| `timestamp()`, `createdAt()` | `timestamp with time zone` | `text`, ISO 8601         | `timestamp(3) with local time zone` | `Date`       |
| `date()`                     | `date`                     | `text`                   | `date`                              | `YYYY-MM-DD` |
| `json<T>()`                  | `jsonb`                    | `text`                   | `json`                              | `T`          |
| `bytes()`                    | `bytea`                    | `blob`                   | `blob`                              | `Uint8Array` |
| `decimal(12, 2)`             | `numeric(12,2)`            | `integer`, in hundredths | `number(12,2)`                      | `string`     |
| `array(text())`              | `text[]`                   | `text`, as JSON          | `json`                              | `string[]`   |
| `vector(1536)`               | `vector(1536)`, pgvector   | `blob`                   | `vector(1536,float32)`              | `number[]`   |

Modifiers: `nullable()`, `default(value)`, `defaultNow()`, `defaultFn(fn)`,
`defaultSql(sql)`, `onUpdate(fn)`, `onUpdateNow()`, `primaryKey()`, `unique()`,
`index()`, `generatedAs(sql)`. `updatedAt()` is a timestamp set on insert and on
every update through the ORM. Like `createdAt()` and `deletedAt()`, it has the
time of the database, not that of the application. `deletedAt()` and `version()`
turn on [soft delete](#soft-delete) and [version checks](#version-checks).

`defaultSql()` has the database compute a default, such as
`uuid().defaultSql('gen_random_uuid()')`. Write it the way the database reports
it, or `check` keeps finding a difference, and shows both: PostgreSQL reports
`now() + interval '1 day'` as `(now() + '1 day'::interval)`.

`decimal()` is exact, for money and the like, and read as text such as
`'12.50'`, since a `number` would round it. A value with more decimal places
than the column throws rather than being rounded. Comparisons, sorting, `sum`,
`min` and `max` are exact too, and `increment()` takes text:
`increment({ id }, { balance: '-4.99' })`. SQLite holds up to 18 digits.

`timestamp({ timeZone: false })` is `timestamp without time zone` on PostgreSQL,
for a table that another ORM made, and its times are read and written as UTC.
`createdAt()`, `updatedAt()` and `deletedAt()` take the option too. It changes
nothing on SQLite and Oracle.

`real({ size: 4 })` and `integer({ size: 2 })` are PostgreSQL's 4-byte `real` and
`smallint`, for a table that another tool made. A `real` keeps about 7 digits, where
`real()` alone is `double precision`. They change nothing on SQLite and Oracle.

`text({ long: true })` holds more than 4000 bytes on Oracle, and is the same as
`text()` elsewhere. Oracle neither sorts nor indexes it.

`array()` holds `text`, `oneOf`, `uuid`, `integer`, `bigint`, `real` or
`boolean` values. `where` compares it with `contains([...])`, for lists that
hold every value, and `overlaps([...])`, for any.

`oneOf([...])` limits the values in TypeScript. `oneOf([...], { check: true })`
has the database refuse others too, whatever writes them. `generate` changes
the constraint with the list, which a PostgreSQL enum type makes hard.

`mapped()` gives a column another type in the application than in the
database, for rows as well as for queries:

```ts
const products = table('products', {
  id: id(),
  price: mapped(integer(), {
    toDatabase: (money: Money) => money.cents,
    fromDatabase: (cents) => new Money(cents),
  }),
});

await db.from(products).find({ where: { price: lt(new Money(500)) } });
```

The database compares and sorts what is stored, here the cents.

### Encrypted columns

`encrypted()` stores a value that only the application can read, with the keys
of [`provideEncryption()`](../core#encryption-and-tokens):

```ts
const customers = table('customers', {
  id: id(),
  taxNumber: encrypted(),
  address: encrypted<Address>().nullable(), // any JSON value
});
```

- The column is `text`. The database can't compare or sort it, so queries only
  take `null` and `ne(null)` for it, and it can't have a default in the schema.
- To find rows by the value, keep a signature beside it, which is the same for
  the same text: `taxNumberKey: encryption.sign(taxNumber, 'tax-number')`.
- A value can only be read in the column it was written for. Before you rename
  the table or the column, keep the old names with
  `encrypted({ purpose: 'customers.tax_number' })`.
- Existing plain text isn't encrypted by a migration. Add a new column, copy
  the values over in the application, and drop the old one.
- After a change of key, update each row with its own values before you remove
  the old key.

### Generated columns

The database can compute a column from others in the row, and keep it up to
date:

```ts
table('lines', {
  id: id(),
  price: integer(),
  quantity: integer(),
  total: integer().generatedAs('price * quantity'),
});
```

The expression is SQL, with column names as the database has them. Queries,
indexes and sorting treat the column like any other, but `Insert` and `Update`
leave it out, so call `generatedAs()` last. Changing the expression computes
every row again. In SQLite a `decimal()` is stored in its smallest unit, which
an expression has to reckon with.

### Checks

`checks` holds every row to rules of your own, whatever writes it:

```ts
table(
  'bookings',
  { startsAt: timestamp(), endsAt: timestamp(), seats: integer() },
  {
    checks: (c) => [
      check('seats', `${c.seats.sql} > 0`),
      check('times', `${c.endsAt.sql} > ${c.startsAt.sql}`),
    ],
  },
);
```

The condition is SQL. The constraint's name carries a hash of it, as a partial
index's does, so changing it replaces the constraint. `generate` and the check
on start leave alone constraints written by hand in a migration.

### Indexes

`.index()` and `.unique()` index one column. Anything else goes in the third
argument, which also takes a primary key over several columns:

```ts
table(
  'memberships',
  {
    userId: integer(),
    teamId: integer(),
    joinedAt: timestamp(),
    leftAt: timestamp().nullable(),
    roles: json<string[]>().default([]),
  },
  {
    primaryKey: (c) => [c.userId, c.teamId],
    indexes: (c) => [
      index(c.teamId, c.joinedAt.desc()),
      unique(c.userId).where(`${c.leftAt.sql} is null`),
      index(c.roles).using('gin'),
    ],
  },
);
```

- `c` holds only this table's columns, so `index()`, `unique()` and
  `primaryKey` can't take a column of another table.
- `.desc()` orders a column descending.
- `.where()` makes a partial index. Its condition is SQL, with column names
  from `c.<key>.sql`. The index's name carries a hash of the condition, so
  changing it drops the old index and creates the new one.
- `.using()` picks the method: `btree` (the default), `hash`, `gin`, `gist` or
  `brin`. SQLite and Oracle only have `btree`, and `generate` refuses anything
  else there.

Indexes are named `<table>_<columns>_idx`, or `_key` when unique.

## Relations and foreign keys

`relations(tables, { ... })` takes tables by name, and for each a function that
declares its relations. It returns the tables with their relations, so export those.
A relation is both how `with` loads rows and where the schema's foreign keys come
from:

- `r.one(target, from)` points this table's `from` column at the target's
  primary key, and adds that foreign key to the schema. `onDelete` is
  `'cascade'`, `'set null'`, `'restrict'` or `'no action'` (the default);
  `foreignKey: false` keeps the relation for `with` but adds no constraint.
  `r.one(target, from, to)` names the target column, for a unique column or a
  table without a single primary key.
- `r.one()` also indexes its `from` column, since the database doesn't do it
  for a foreign key: without one, deleting a target row scans this table, as
  does `r.many()` loading from the other side. It's skipped when the primary
  key, or a btree index without `where`, already starts with the column.
  `index: false` turns it off.
- `r.many(target, to)` is the other side: rows of the target whose `to` column
  holds this table's primary key. It adds nothing to the schema, since the
  `r.one()` on the target already does.
- `r.manyToMany(target, link, { from, to })` reaches rows of the target through a
  third table: `from` is its column holding this table's primary key and `to`
  its column holding the target's. It adds nothing to the schema either; give
  the linking table a `r.one()` for each column.
- Both take the order of the rows, which a query can override:
  `r.many('steps', 'recipeId', { orderBy: { position: 'asc' } })`, and next to
  `from` and `to` for `r.manyToMany()`. Without one, rows are in the order of
  their primary key. For `id()` that is the order they were inserted in. For a
  random `uuid()` it's an arbitrary one, so say which you want.

```ts
export const { recipes, tags, recipeTags } = relations(
  {
    recipes: table('recipes', { id: id(), name: text() }),
    tags: table('tags', { id: id(), name: text().unique() }),
    recipeTags: table(
      'recipe_tags',
      { recipeId: integer(), tagId: integer() },
      { primaryKey: (c) => [c.recipeId, c.tagId] },
    ),
  },
  {
    recipes: (r) => ({
      tags: r.manyToMany('tags', 'recipeTags', {
        from: 'recipeId',
        to: 'tagId',
        orderBy: { name: 'asc' },
      }),
    }),
    recipeTags: (r) => ({
      recipe: r.one('recipes', 'recipeId', { onDelete: 'cascade' }),
      tag: r.one('tags', 'tagId', { onDelete: 'cascade' }),
    }),
  },
);

await db.from(recipeTags).insertOrIgnore([{ recipeId, tagId }]);
```

The names are those of the first argument, and the compiler checks them along with
the keys. Tables can relate in both directions, and to themselves, in whatever order
you list them.

Tables that aren't related to each other can be in a `relations()` of their own.
Where one feature's tables point at another's, give it the table that the other
exports, which keeps the relations it has:

```ts
import { users } from '../users/schema.ts';

export const { orders } = relations(
  { users, orders: table('orders', { id: id(), userId: integer() }) },
  { orders: (r) => ({ user: r.one('users', 'userId') }) },
);
```

## Views

A view is a query to read as if it were a table. `generate` creates it with
the tables:

```ts
export const customerTotals = view(
  'customer_totals',
  { customerId: integer().primaryKey(), orders: integer(), total: integer() },
  {
    as: `select customer_id, count(*) as orders, sum(price) as total
      from orders group by customer_id`,
  },
);

await db.from(customerTotals).find({
  where: { total: gt(100) },
  orderBy: { total: 'desc' },
});
```

- The query is SQL, and names its columns as the view's are named in the
  database.
- `primaryKey()` marks what tells the rows apart. The database does not check
  it, but `page()` and relations need it. A view can have relations and be the
  target of them, with no foreign keys.
- Changing the query replaces the view, along with those created after it,
  which may read it. So does changing a table in a way the database refuses
  while views read it.
- Writing to a view throws.

PostgreSQL and Oracle can keep the rows on disk, with `materialized: true` and `indexes`.
They stay as they are until `await db.from(customerTotals).refresh()`, for
example in a [scheduled job](../core#scheduled-jobs). With a unique index,
`refresh({ concurrently: true })` lets others read in the meantime, as they always
can on Oracle.

## Type checking

Every string that names a column or relation is a union of the real names, so
editors complete it and a renamed or removed column is a type error at each
use:

- `r.one()` and `r.many()` take only keys whose values fit the other side:
  `r.one('users', 'authorName')` fails when `users` has an integer primary key,
  and a table with a composite primary key needs `to`.
- `index()`, `unique()` and `primaryKey` take only the table's own columns,
  and `.using()` only the [methods of an index](#indexes).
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
    or: [{ name: includes('soup') }, { servings: gt(4) }],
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

Without `orderBy`, `find()` returns rows in whatever order the database reads
them, which can change from one query to the next.

A value in `where` matches by equality, `null` by `is null`. The operators are
`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between` and `anyOf`, combined with `and`,
`or` and `not`. Text also has:

- `includes`, `startsWith` and `endsWith`, which ignore case and take every
  character for what it is. Use these for what somebody typed.
- `like` and `ilike`, which take a pattern: `%` is any text and `_` any character.

`count` and `exists` answer without reading rows.

PostgreSQL keeps timestamps to the microsecond and a `Date` to the
millisecond, so a `createdAt` read from a row may not equal the stored one.
Compare with `gte` and `lt` rather than by equality. `page()` cursors keep the
full precision.

For conditions the operators do not cover, see [conditions in SQL](#conditions-in-sql).

### Conditions that may be missing

A condition whose value is `undefined` throws, whatever is beside it, so that a
value which went missing by mistake can't show more rows than you asked for. For
filters that a client may leave out, say so with `optional()`:

```ts
await db.from(recipes).find({
  where: {
    authorId: optional(query.author),
    name: optional(query.q, includes),
    or: [
      { servings: optional(query.servings, gte) },
      { createdAt: optional(query.since, gte) },
    ],
  },
});
```

The second argument makes the condition from the value. An `and`, `or`, `not` or
relation with nothing left in it is left out too. `{}` finds every row, but
`update`, `delete` and the like need a `where` that names some.

### One row

```ts
const note = await db.from(notes).get({ id });
await db.from(notes).updateOne({ id }, { pinned: true });
await db.from(notes).deleteOne({ id }, { missing: 'That note is gone.' });
```

- `get`, `updateOne` and `deleteOne` are for a row that should be there. Without
  one they throw a `RowNotFoundError`, which HTTP answers with a 404. `missing` is
  what it says to the client.
- Their `where` has to name the primary key or a unique index, so that it can't
  mean several rows. More conditions can stand beside it:
  `get({ id, ownerId: principal().id })`.
- `findOne(where, options)` is the first of the rows that match, or `undefined`:
  `findOne({ ownerId }, { orderBy: { createdAt: 'desc' } })`.
- `updateOne` with nothing to set returns the row as it is.
- The 404 is for the row that a request names. For one that has to exist whatever
  the client sent, such as a row of settings, use `findOne()` and throw an error of
  your own, or a mistake of yours looks like one of theirs.

### Related rows

A relation in `where` takes conditions on the related rows. A `one()` relation
takes them directly, and a `many()` or `manyToMany()` relation takes `some`,
`none` or `every`:

```ts
await db.from(recipes).find({
  where: {
    author: { role: 'admin' },
    steps: { some: { photo: ne(null) }, none: { draft: true } },
  },
});
```

They nest, combine with `and`, `or` and `not`, and work in `update`, `delete`,
`count` and `aggregate` too. `every` also matches a row with no related rows,
`{ none: {} }` matches only those, and `{ author: {} }` matches rows that have
an author. Each is an `exists` subquery, so no row comes back twice.

### Loading relations

`with` loads each relation in one more query, or two for `r.manyToMany()`,
typed in the result: `r.one()` is the row, or null when the key is nullable,
and the others an array. Outside a transaction the relations of a table load
at the same time, each on its own connection. Options
in place of `true` choose the related rows' columns and relations of their
own, and for `r.many()` and `r.manyToMany()` which rows and in what order:

```ts
const found = await db.from(posts).find({
  with: {
    author: { select: ['name'] },
    comments: {
      where: { hidden: false },
      orderBy: { createdAt: 'asc' },
      with: { author: true },
    },
  },
});
```

It nests as deep as you like, also back to where it came from:
`with: { author: { with: { posts: true } } }`.

### Choosing columns

`select` reads only some columns, and the rows are typed to match:

```ts
const titles = await db.from(recipes).find({ select: ['id', 'name'] });
```

`distinct: true` leaves out rows whose selected columns repeat:
`find({ select: ['course'], distinct: true })`.

Relations take `select` too: `with: { photos: { select: ['id', 'position'] } }`.

Writes return the rows as stored, with every column. `select` returns only some, so
that a large one, such as the content of a photo, isn't read back for nothing:

```ts
await db.from(photos).update({ id }, { position }, { select: ['id'] });
const { id, createdAt } = await db
  .from(photos)
  .insert(photo, { select: ['id', 'createdAt'] });
```

### Writing several rows

`insertMany` inserts every row or, if one fails, none. `upsert` overwrites the
columns it is given, or those in `update`, when a row conflicts; `upsertMany`
does so for many rows, and the later of two rows for one key wins. A column left
to its `defaultFn`, such as a generated id, keeps its stored value, and
`updatedAt()` advances. `insertOrIgnore` skips rows that conflict instead, and
returns those it inserted:

```ts
await db.from(prices).upsertMany(quotes, { conflict: ['symbol'] });
const added = await db.from(tags).insertOrIgnore([{ slug: 'soup' }]);
```

`increment()` adds to numeric columns in the database, so concurrent updates
are not lost: `await db.from(posts).increment({ id }, { views: 1 })`.

### Pages

`page()` pages by keyset rather than offset, so pages stay stable while rows
are added and deep pages stay fast. Rows are sorted by `orderBy` and then the
primary key; pass the `next` cursor back as `after` for the next page.
Cursors are opaque strings, safe to hand to clients, and a cursor that
cannot be read throws `CursorError`, which HTTP answers with a 400:

```ts
const page = await db.from(recipes).page({
  orderBy: { createdAt: 'desc' },
  limit: 20,
  after: query.cursor,
});
return { items: page.items, next: page.next };
```

### Large results

`stream()` takes the options of `find()` and yields one row at a time, read
from the database in batches, for results too large to hold in memory:

```ts
for await (const recipe of db
  .from(recipes)
  .stream({ with: { author: true } })) {
  await index.add(recipe);
}
```

### Totals

`aggregate()` computes `count`, `sum`, `avg`, `min` and `max`, over every
matching row or per group. Results are typed and converted: counts are
numbers, sums of `bigint` columns are bigints, and `min` and `max` have the
column's type.

```ts
const totals = await db.from(tasks).aggregate({
  where: { done: false },
  groupBy: ['projectId'],
  select: { open: count(), estimate: sum('estimate') },
  orderBy: { estimate: 'desc' },
});
```

`countDistinct()` counts different values, and `having` keeps only the groups
that match, by their grouped columns or aggregates:

```ts
const busy = await db.from(tasks).aggregate({
  groupBy: ['projectId'],
  select: { open: count(), people: countDistinct('ownerId') },
  having: { open: gt(10) },
});
```

### Locking rows

`forUpdate` locks the rows found until the transaction ends. With
`'skip locked'`, workers can share a table as a queue without taking the same
row:

```ts
await db.transaction(async () => {
  const job = await db
    .from(jobs)
    .findOne(
      { doneAt: null },
      { orderBy: { id: 'asc' }, forUpdate: 'skip locked' },
    );
  if (job !== undefined) {
    await run(job);
    await db.from(jobs).update({ id: job.id }, { doneAt: new Date() });
  }
});
```

SQLite has no row locks, and needs none: its transactions keep every other
writer out from the start, unless their mode is `deferred`.

### Conditions in SQL

Where the operators don't reach, `sql` takes a condition written
with the database's `sql` tag, using the database's column names:

```ts
await db.from(recipes).find({
  where: { authorId, sql: sql`length(${sql.identifier('name')}) > ${40}` },
});
```

### Within JSON

`matching()` looks inside a `json()` column, at any depth, whatever else the
value holds. Keys and values follow the column's type:

```ts
await db.from(users).find({
  where: {
    settings: matching({
      theme: 'dark',
      editor: { fontSize: gte(14) },
      tags: contains(['beta']),
    }),
  },
});
```

`null` matches a key that is null or missing. A condition on a string, number
or boolean matches only values of that type. Lists take `contains()` and
`overlaps()`, which also work on a column that is a list itself. A plain object
in place of `matching()` compares the whole value.

### Search

A table with the `search` option can be searched the way people type into a
search box:

```ts
const recipes = table(
  'recipes',
  { id: id(), title: text(), body: text() },
  { search: { columns: ['title', 'body'] } },
);

await db.from(recipes).search('tomato soup -cream', { limit: 20 });
await db.from(recipes).count({ matches: '"tomato soup" or stew' });
```

`search()` returns the best matches first, where a match in an earlier column
counts for more, and takes `where`, `select`, `with`, `limit` and `offset`.
`matches` in a `where` only filters, so it works in `page()`, `count()` and
the rest. Every word has to match, `or` allows either side, `"quotes"` keep
words together and `-` leaves out rows with a word.

- **PostgreSQL** finds other forms of a word, such as `tomatoes`, by the rules of
  `language`: `english` by default, or `simple` for none. `generate` adds an
  index. It holds up to 1 MB of words per row, and longer text fails to insert.
- **SQLite** and **Oracle** look for the text itself, also inside words, and read
  every row. That suits development and small tables. Only the first 32 words
  within the first 256 characters of a search count, so that a long one can't
  keep the database busy.

### Nearest vectors

A `vector()` column holds an embedding: the numbers a model gives for a text or
an image, close together for things that mean something similar. `nearest()`
finds the rows closest to another one:

```ts
const notes = table('notes', {
  id: id(),
  body: text(),
  embedding: vector(1536).index(),
});

const found = await db.from(notes).nearest('embedding', await embed(question), {
  where: { ownerId },
  limit: 5,
});
found[0]; // { row: { id: 7, body: '…' }, distance: 0.12 }
```

It takes `where`, `select`, `with`, `offset`, and `within` for the furthest
distance to accept. Distances are `cosine`, from 0 for the same direction to 2
for the opposite one, unless the column says otherwise:
`vector(1536, { distance: 'euclidean' })`, or `'dot'` for the negated dot
product.

- **PostgreSQL** needs the [pgvector](https://github.com/pgvector/pgvector)
  extension on the server; the generated migration turns it on. `.index()`
  builds an HNSW index, for up to 2,000 numbers. It is approximate: it can miss
  a near row, and it applies `where` to the rows it finds, so a narrow `where`
  can return fewer than `limit`. Leave the index out for exact results.
- **SQLite** compares every row that matches `where`, so results are exact, and
  slow on large tables. It has no index for vectors and `.index()` does nothing.
- **Oracle** also compares every row, unless a migration of your own makes a
  vector index. `.index()` does nothing.

### Soft delete

On a table with a `deletedAt()` column, `delete` sets it and keeps the row.
Queries, updates and `r.many()` relations then leave the row out:

```ts
const notes = table('notes', {
  id: id(),
  body: text(),
  deletedAt: deletedAt(),
});

await db.from(notes).delete({ id });
await db
  .from(notes)
  .withDeleted()
  .find({ where: { deletedAt: ne(null) } });
await db.from(notes).restore({ id });
await db.from(notes).purge({ deletedAt: lt(monthAgo) });
```

- `withDeleted()` includes deleted rows, and those of the relations it loads or
  filters by.
- `purge` deletes rows for good, whether or not they were marked first.
- An `r.one()` relation still leads to a deleted row, so that a post keeps its
  author. Check the related row's `deletedAt`, or filter with
  `{ author: { deletedAt: null } }`.
- `upsert` restores the deleted row it conflicts with.
- Marking a row deletes nothing else: `onDelete` applies only to `purge`.
- Unique indexes still count deleted rows. To free their values, use
  ``unique(c.slug).where(`${c.deletedAt.sql} is null`)`` in place of
  `.unique()`. `upsert` can't use such an index for its `conflict`.
- Queries written with `sql` see every row.

### Version checks

A `version()` column counts a row's writes. `updateUnchanged` updates a row
only if it is still as it was read, so that when two people edit the same
thing, the second doesn't silently undo the first one's work:

```ts
const pages = table('pages', { id: id(), body: text(), version: version() });

const page = await db.from(pages).get({ id });
await db.from(pages).updateUnchanged(page, { body });
```

It throws `StaleRowError` if the row was changed or deleted since, which HTTP
answers with a 409. The row can
come from a client too, as `{ id: params.id, version: body.version }`. Every
update through the ORM adds one to the version, but one written with `sql` has
to do so itself.

### Rows in scope

`scopedTo()` keeps a table to the rows with one value, such as those of the
customer that a request is for. It takes a function that returns the current
one. `tenantScope` from `@tessellation/core` returns the
[tenant](../core#tenants):

```ts
const projects = table(
  'projects',
  { id: id(), tenantId: text().scopedTo(tenantScope), slug: text() },
  { indexes: (c) => [unique(c.tenantId, c.slug)] },
);

await withTenant('acme', async () => {
  await db.from(projects).insert({ slug: 'launch' }); // tenantId is 'acme'
  await db.from(projects).find(); // only those of 'acme'
});
```

- **Reads, updates and deletes** find no other rows, whatever `where` says. That
  goes for related rows in `with`, for filters over relations, and for
  `withDeleted()` too.
- **Inserts** get the value. Writing another one throws.
- **Unique indexes** need the column too, or one customer's `launch` keeps the
  others from having one. An `upsert()` that meets a row outside the scope
  throws, and changes nothing.
- **Queries written with `sql`** are not limited: compare the column yourself.
- **No value:** when the function returns undefined there is no limit, as inside
  `acrossTenants()`. Without a tenant `tenantScope` throws.

## Schemas for routes

`@tessellation/orm/zod` makes [zod](https://zod.dev) objects from a table, so that
a route doesn't repeat its columns. Install `zod` to use it:

```ts
import {
  insertSchema,
  paramsSchema,
  rowSchema,
  updateSchema,
} from '@tessellation/orm/zod';

const Note = rowSchema(notes, ['id', 'text', 'pinned']).meta({ id: 'Note' });

routes('/notes', (r) => [
  r.get('/', {
    query: paramsSchema(notes, ['pinned']).partial(),
    response: z.array(Note),
    handler: ({ query }) =>
      inject(Database)
        .from(notes)
        .find({ where: { pinned: optional(query.pinned) } }),
  }),
  r.patch('/:id', {
    params: paramsSchema(notes, ['id']),
    body: updateSchema(notes, ['text', 'pinned']),
    response: Note,
    handler: ({ params, body }) =>
      inject(Database).from(notes).updateOne(params, body),
  }),
]);
```

| Function       | For                 | What it does                                                                         |
| -------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `rowSchema`    | `response`          | The columns as rows have them                                                        |
| `insertSchema` | `body` of a `POST`  | Columns with a default or that may be null are optional. Reads dates from ISO 8601   |
| `updateSchema` | `body` of a `PATCH` | Every column is optional                                                             |
| `paramsSchema` | `params`, `query`   | Reads numbers and booleans from text, and refuses numbers that the column can't hold |

- **You list the columns**, always. A column that is added to the table later isn't
  sent to clients, or set by them, until you list it.
- **They are zod objects.** Add rules and fields with `extend()`:
  `insertSchema(notes, ['pinned']).extend({ text: z.string().trim().min(1) })`.
- **`json()`, `mapped()`, `encrypted()` and `bytes()`** columns hold what the table
  can't describe, so `insertSchema` refuses them. Add them with `extend()`.
- JSON has no `bigint`. A `bigint()` column is read from text in a `body`; to send
  one, convert it to text yourself.

## Broken constraints

`constraintViolation()` tells which rule of the database an error is about, the
same way for PostgreSQL, SQLite and Oracle: `unique`, `reference`, `required` or
`check`, with the columns or the constraint where the database names them. Let
the database decide, rather than looking first, since another request can insert
the same value in between:

```ts
try {
  await db.from(users).insert({ email });
} catch (error) {
  if (constraintViolation(error)?.kind === 'unique') {
    throw conflict('This address has an account already.');
  }
  throw error;
}
```

Or answer 409 to all of them, in one place:

```ts
provideErrorMappers((error) => {
  const broken = constraintViolation(error);
  return broken?.kind === 'unique'
    ? conflict(`Another row has this ${broken.columns.join(' and ')}.`)
    : undefined;
});
```

In a PostgreSQL transaction a failed query ends it. To carry on, put the query
in a `transaction()` of its own, which is a savepoint.

## Audit log

`auditStore()` keeps what `audit()` from `@tessellation/core` records in
`auditTable`, a table named `audit_log`:

```ts
providers: [
  provideDatabase({ tables: [orders, auditTable] }),
  provideAudit(() => auditStore(inject(Database))),
];

const history = await db.from(auditTable).find({
  where: { targetType: 'order', targetId: id },
  orderBy: { at: 'desc' },
});
```

Entries join the transaction `audit()` is called in. To keep the application
from changing its own history, grant its PostgreSQL user only `insert` and
`select` on the table. Nothing is deleted on its own: remove old entries with a
job.

## Factories and seed data

`factory()` builds rows from defaults that take a sequence number, so unique
columns stay unique. `create()` and `createMany()` insert through any
database package's `Database`:

```ts
const people = factory(users, (n) => ({
  email: `user${n}@example.com`,
  name: `User ${n}`,
}));
const posts = factory(postTable, (n) => ({ title: `Post ${n}`, authorId: 0 }));

const ada = await people.create(db, { name: 'Ada' });
await posts.createMany(db, 20, (n) => ({ authorId: ada.id, views: n * 10 }));
```

The same factories seed a development database. A script that boots the
application with `bootstrapApplication()` and calls them inside
`db.transaction()` either seeds everything or nothing.

## Migrations

The [`tessellation`](../cli#tessellation-db) command makes migrations and applies
them. It reads the tables that `src/schema.ts` exports, and the migrations directory
and the database from the application's config files:

```sh
pnpm exec tessellation db generate add_recipe_tags
pnpm exec tessellation db check
pnpm exec tessellation db migrate
pnpm exec tessellation db status
pnpm exec tessellation db rollback --steps 2
pnpm exec tessellation db migrate --profile prod --config reporting
```

- `--schema <module>` names another module with the tables.
- `--config <section>` names another section than `postgres`, `sqlite` or `oracle`.
- `--migrations` and `--database` override what the section says.

Each database package has the same command by itself, without `.env` and the `dev`
profile, for where `@tessellation/cli` isn't installed: `tessellation-postgres`,
`tessellation-sqlite` and `tessellation-oracle`.

Set `migrations` in the config files rather than only in
`provideDatabase()`, so the command finds it.

For a program that is bundled or compiled, `index` writes `index.ts` in the
migrations directory, which exports all of them for
[`provideDatabase({ migrations })`](../postgres#migrations). `generate` then keeps
it up to date, and `check` fails when it isn't.

`generate` applies the existing migrations to a scratch database, compares it
with the tables, and writes the next numbered module, with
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

`check --database <database>` compares the tables with those of a database that
exists, such as the one in production, and lists each difference. It only reads
the database, and runs no migration:

```sh
pnpm exec tessellation db check --database "$DATABASE_URL"
```

When `check` passes both with and without `--database`, the migrations make what
that database has. Tables in the database that your code doesn't define are left
out of it.

For a PostgreSQL database that another tool made, `generate <name> --baseline`
writes the first migration from its tables. See
[adopting an existing database](../../docs/existing-database.md).

A PostgreSQL column that is `timestamp` in the database and `timestamp()` in the
table, which has a zone, is converted `at time zone 'UTC'`. The warning asks you
to change that where the times were stored in another zone. To keep the type, use
`timestamp({ timeZone: false })`. Oracle takes such times for UTC too, as its
sessions are on UTC. For another zone, change the conversion to
`cast(from_tz("MADE_AT_OLD", 'America/Toronto') as …)`, and cast a `date` to
`timestamp` first.

`migrate` applies the pending migrations, which is what the application does
on start, and `status` lists each one and whether it is applied. `rollback`
runs the newest migration's `down` and forgets it; `--steps` rolls back more
than one. It refuses a migration whose file changed after it was applied or
that has no `down`. `.sql` migrations still work and are forward only.

Where this command isn't installed, such as in a production image, the
application has two of its own: `run migrations` and `run rollback`
([more](../../docs/deployment.md#undo-a-migration)).

PostgreSQL migrations are built in PGlite (install `@electric-sql/pglite` and
`@electric-sql/pglite-socket`, and `@electric-sql/pglite-pgvector` for
`vector()` columns), or with `--url`, in a temporary schema of a scratch
database. That schema has the functions of an extension installed among other
tables, but not its types and operators, so for vectors give `--url` an empty
database. The tables that are already at `--url` are neither read nor changed:
`check --database` compares those. SQLite migrations are built in memory;
changes SQLite cannot make in place rebuild the table and keep its rows, its next id,
and the checks, unique constraints, collations, triggers and indexes on expressions
that were written by hand. Oracle migrations are built in the schema of [a user made for it](../oracle#tables), named with `--url`.

Pass the tables to `provideDatabase({ tables })` to compare them with the
database after migrations run on start. Differences are logged at warn, or fail
the start with `checkSchema: fail`.

## Database packages

`@tessellation/postgres`, `@tessellation/sqlite` and `@tessellation/oracle` share
their SQL layer through `@tessellation/orm/dialect`: the `sql` tag (`createSqlTag`), the
migration runner (`Migrator` over a `MigrationStore`), migration files, the
startup schema check, schema introspection types and the `generate`/`check`
command. A driver package supplies the connection, its `QueryDialect` and
`SchemaDialect`, and a `MigrationStore`.

Applications import only `@tessellation/orm`: columns, `table`, `index`,
`unique`, `relations`, conditions such as `eq`, `Repository` and the row types,
and `@tessellation/orm/zod`. They never import `/dialect`.
