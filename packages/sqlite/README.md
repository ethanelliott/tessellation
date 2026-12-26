# @tessellation/sqlite

SQLite on `node:sqlite`: injection-safe SQL templates, ambient transactions,
migrations, online backups, readiness, metrics and tracing, with no native
dependency. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/sqlite
```

```ts
await bootstrapApplication({
  providers: [
    provideHealthServer(),
    provideDatabase(),
    provideRoutes(recipeRoutes),
    provideHttp(),
  ],
});
```

```yaml
sqlite:
  path: ${env:DATA_DIR:-data}/app.db
  slowQuery: 200ms
  migrations: migrations
```

The file and its directory are created if missing; `:memory:` gives a
database that lasts as long as the application. Defaults: write-ahead logging,
`synchronous = normal`, foreign keys enforced and a 5s busy timeout. Settings
passed to `provideDatabase()` are defaults that the `sqlite` section
overrides.

## Queries

```ts
class Recipes {
  private readonly db = inject(Database);

  search(owner: string, limit: number) {
    const byOwner = sql`owner = ${owner}`;
    return this.db.many<Recipe>(
      sql`select * from recipes where ${byOwner} limit +${limit}`,
    );
  }
}
```

Values in `sql` templates are always bound as parameters. Booleans become
`1`/`0`, dates ISO 8601 text, and plain objects and arrays JSON text;
`Uint8Array` is stored as a blob. `undefined` is refused. `sql.identifier()`,
`sql.join()` and `sql.unsafe()` cover trusted dynamic parts.

`query()` returns `{ rows, rowCount, lastInsertRowid }`; `many()`, `one()`, `first()` and
`value()` are shortcuts. `one()` and `value()` expect at most one row and throw
on more; `first()` takes the first of several. Prepared statements are cached
(`statementCache`, default 100).

Integers are read as numbers, and those too large for one, beyond 2⁵³, as
`bigint`s.

SQLite plans a query again each time a value is bound to `limit`, which can take
longer than the query. The ORM avoids that. In a query of your own that runs
often, write `limit +${limit}`.

## Transactions

```ts
await db.transaction(async () => {
  await inject(Recipes).create(recipe);
  await inject(AuditLog).record('recipe created');
});
```

Every query inside `transaction()`, from any service, runs in the transaction.
Nested calls create savepoints and run one after another. The database holds a
single connection, so queries from outside a running transaction wait for it
to finish. `mode` is `immediate` by default, taking the write lock at the
start; `deferred` and `exclusive` are also accepted.

`afterCommit()` runs a function once the transaction it is called in has
committed, and never if it rolls back:

```ts
await db.transaction(async () => {
  const order = await db.from(orders).insert(values);
  await db.afterCommit(() => topics.publish('orders', order.id));
});
```

`transaction()` waits for these functions, which run in order outside the
transaction. In a nested `transaction()` they wait for the outermost one, and
are dropped if either rolls back. Outside a transaction the function runs at
once. One that throws is logged and does not fail `transaction()`, which has
already committed. The process may also stop between the two, so use this for
what may be missed, not for work that must happen.

## Large results

`stream()` reads a result in batches of 1000 rows, or `batch`, rather than
holding all of it in memory. Tables take the same options as `find()`, and
relations in `with` load for each batch:

```ts
for await (const order of db.from(orders).stream({ with: { lines: true } })) {
  file.write(toCsv(order));
}
for await (const row of db.stream<Total>(sql`select ...`, { batch: 200 })) {
}
```

Other queries run between batches, so rows written while the loop runs may
appear in it. Put the loop in a `transaction()` to keep writers out.

## Migrations

Files in `sqlite.migrations` are applied on start, in name order, each once
and in its own transaction. Startup fails if an applied file has changed: add
a new migration instead.

A migration is a module that exports `up` and, to be reversible, `down`, as
`generate` writes them; or a `.sql` file, which is forward only. Prefer
modules:

```ts
import type { MigrationContext } from '@tessellation/sqlite';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(
    `alter table projects add column archived boolean not null default false`,
  );
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(`alter table projects drop column archived`);
}
```

`db.query` takes a string or a `sql` query. A module that exports
`transaction = false` runs outside one, as does a `.sql` file that starts with
`-- tessellation: no-transaction`, for statements such as `vacuum`.

A program that is bundled or compiled, such as with `bun compile`, has no
directory to read. `tessellation-sqlite index` writes `migrations/index.ts`, which
exports all of them:

```ts
import { migrations } from '../migrations/index.ts';

provideDatabase({ migrations, tables });
```

- `generate` adds each new migration to it. After writing or changing a file by
  hand, run `index` again. `check` exits 1 when you forgot, so run it in CI.
- You can also list them yourself, each under the name of its file:
  `{ '0001_create_projects.ts': createProjects }`, with the text of the file for
  `.sql`.
- Keep `sqlite.migrations` in the config files: the `tessellation-sqlite` command
  works on that directory. Where it's there, the application warns on start about
  migrations that the list leaves out, and `doctor` reports them.
- A database can go from the directory to the list and back. The program doesn't
  know the text of a module, though, so it can't tell when an applied one has
  changed.

`db.rollback(steps)` runs the `down` of the last `steps` migrations
applied, newest first, and forgets them. It refuses one whose file changed or
that has no `down`.

`db.migrationStatus()` reports each migration without applying any.

The application has a command for each, which also works in a compiled program
and doesn't apply what is pending first ([more](../../docs/deployment.md#undo-a-migration)):

```sh
node src/main.ts run migrations
node src/main.ts run rollback --steps 1
```

## Tables

`db.from(table)` queries a table defined with
[`@tessellation/orm`](../orm), with typed rows and relations:

```ts
const recent = await db.from(recipes).find({
  where: { authorId },
  orderBy: { createdAt: 'desc' },
  with: { author: true },
});
```

`tessellation-sqlite generate <name> --schema <module>` writes the migration
the tables need ([commands](../orm#migrations)). With `provideDatabase({ tables })`, the
database is compared with them on start: differences are logged at warn, or
fail the start with `checkSchema: fail`.

## Job queues

`provideQueues()` keeps the jobs of core's [`defineQueue()`](../core#job-queues)
in this database, in the tables `tessellation_jobs` and
`tessellation_job_waits`. It creates them on start:

```ts
providers: [
  provideDatabase({ path: 'data/app.db' }),
  provideQueues(),
  provideWorker({
    queue: Receipts,
    run: ({ data }) => inject(Mailer).sendReceipt(data.orderId),
  }),
];
```

A worker in the process that adds a job runs it at once. Those in other
processes that use the same file find it within `queues.pollInterval`. A worker
with `transaction: true` keeps every other query waiting while a job runs, so
use it only for short ones.

## Backups

```ts
await db.backup(`backups/${new Date().toISOString().slice(0, 10)}.db`);
```

Copies the database while the application keeps running; queries wait until
the copy finishes.

## Several databases

`Database` is configured under `sqlite`. `defineDatabase(name)` defines
another, configured under its own section, with its own connection,
transactions, migrations and readiness check:

```ts
export const Cache = defineDatabase('cache');

providers: [
  provideDatabase(),
  provideDatabase(Cache, { path: 'data/cache.db' }),
];

await inject(Cache).query(sql`delete from entries where expires < ${now}`);
```

## Testing

`testTransaction()` opens a transaction that every query joins, so a test
can write freely and `rollback()` undoes it all. Tests then share one
migrated database instead of truncating tables between them:

```ts
let test: TestTransaction;
beforeEach(async () => {
  test = await db.testTransaction();
});
afterEach(() => test.rollback());
```

`transaction()` calls inside become savepoints, so code that rolls back its
own work still does. Open the test transaction after the application has
started, since migrations need their own transactions. Rows for tests
and seed scripts come from `factory()` in `@tessellation/orm`.

## Observability

With `provideMetrics()`: `db_query_duration_seconds`, labelled with the
`database` name. With `provideTracing()`: a span per query. Queries slower than
`slowQuery` are logged at warn. Each database adds a readiness check under its
name that runs `select 1`.
