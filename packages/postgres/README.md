# @tessellation/postgres

PostgreSQL on `pg`: a pooled client with injection-safe SQL templates, ambient
transactions, migrations, readiness, metrics and tracing. Needs Node.js 26 or
later.

```sh
pnpm add @tessellation/core @tessellation/postgres
```

```ts
await bootstrapApplication({
  providers: [
    provideHealthServer(),
    provideDatabase(),
    provideRoutes(projectRoutes),
    provideHttp(),
  ],
});
```

```yaml
postgres:
  url: ${env:DATABASE_URL}
  max: 20
  statementTimeout: 30s
  slowQuery: 500ms
  migrations: migrations
```

## Queries

```ts
class Projects {
  private readonly db = inject(Database);

  search(owner: string, limit: number) {
    const byOwner = sql`owner = ${owner}`;
    return this.db.many<Project>(
      sql`select * from projects where ${byOwner} limit ${limit}`,
    );
  }
}
```

Values in `sql` templates are always sent as parameters. `sql.identifier()`,
`sql.join()` and `sql.unsafe()` cover trusted dynamic parts. `query()` returns
`{ rows, rowCount }`; `many()`, `one()`, `first()` and `value()` are shortcuts.
`one()` and `value()` expect at most one row and throw on more; `first()` takes
the first of several.

`preparedStatements: 200` keeps up to 200 different queries prepared on each
connection once they repeat, so PostgreSQL can reuse their plans. It pays off
for joins and other queries that take longer to plan than to run, and makes no
difference to a lookup by primary key. It is off by default because prepared
statements belong to a connection: behind PgBouncer in transaction mode, set
its `max_prepared_statements` first. After a migration changes what a query
returns, the query is prepared again; one that hits this inside a transaction
fails once.

## Transactions

```ts
await db.transaction(async () => {
  await inject(Projects).create(project);
  await inject(AuditLog).record('project created');
});
```

Every query inside `transaction()`, from any service, runs in the transaction.
Nested calls create savepoints. Options: `isolation`, `readOnly` and `retries`,
which reruns the function after a serialization failure or deadlock.

After a failed query, PostgreSQL refuses the rest of the transaction and rolls
it back, so `transaction()` throws even if the function catches the error. Run
a query that may fail in a nested `transaction()`, which undoes only itself.

```ts
await db.transaction(() => transfer(from, to, amount), {
  isolation: 'serializable',
  retries: 3,
});
```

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

## Interrupting queries

Inside [`interruptible()`](../core/README.md#interrupting-work), queries end when
the signal aborts, also those that services make:

```ts
r.get('/reports/yearly', {
  handler: ({ signal }) =>
    interruptible(signal, () => inject(Reports).yearly()),
});
```

PostgreSQL is asked to stop the query, and its connection goes back to the pool.
Without this, the reports of clients that left keep running, and with enough of
them no connection is free for anyone else.

- A transaction rolls back, and isn't run again. When its work is done, it
  commits, and `afterCommit()` functions run to the end.
- Waiting for a free connection ends too.
- A query that finishes before PostgreSQL gets to stop it succeeds as usual.
- Taking jobs from a queue, listening for topics, and a migration that has begun
  are never interrupted.
- When PostgreSQL can't be asked, or doesn't stop the query in five seconds, the
  connection is closed.

## Large results

`stream()` reads a result in batches of 1000 rows, or `batch`, rather than
holding all of it in memory. Tables take the same options as `find()`, and
relations in `with` load for each batch:

```ts
for await (const order of db.from(orders).stream({ with: { lines: true } })) {
  await index.add(order);
}
for await (const row of db.stream<Total>(sql`select ...`, { batch: 200 })) {
}
```

It uses a cursor. Outside a transaction it holds one connection from the pool,
and a transaction of its own, until the loop ends, so every row comes from the
same moment.

## Migrations

Files in `postgres.migrations` are applied on start, in name order, each once
and in its own transaction. Startup fails if an applied file has changed: add
a new migration instead.

A migration is a module that exports `up` and, to be reversible, `down`, as
`generate` writes them; or a `.sql` file, which is forward only. Prefer
modules:

```ts
import type { MigrationContext } from '@tessellation/postgres';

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
`transaction = false` runs outside one. A `.sql` file that starts with
`-- tessellation: no-transaction` does too:

```sql
-- tessellation: no-transaction
create index concurrently if not exists projects_owner on projects (owner);
```

A program that is bundled or compiled, such as with `bun compile`, has no
directory to read. `tessellation db index` writes `migrations/index.ts`, which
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
- Keep `postgres.migrations` in the config files: the `tessellation db` command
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

`tessellation db generate <name>` writes the migration
the tables need ([commands](../orm#migrations)). With `provideDatabase({ tables })`, the
database is compared with them on start: differences are logged at warn, or
fail the start with `checkSchema: fail`.

## Several databases

`Database` is configured under `postgres`. `defineDatabase(name)` defines
another, configured under its own section, with its own pool, transactions,
migrations and readiness check:

```ts
export const Reporting = defineDatabase('reporting');

providers: [provideDatabase(), provideDatabase(Reporting, { max: 5 })];

const rows = await inject(Reporting).many(sql`select * from daily_totals`);
```

```yaml
reporting:
  url: ${env:REPORTING_URL}
```

`provideJobLock({ database: Reporting })` keeps job locks there.

## Read replicas

List the replicas, and choose what reads from them with `onReplica()`:

```yaml
postgres:
  url: ${env:DATABASE_URL}
  replicas: ${env:REPLICA_URLS} # comma-separated, or a list
```

```ts
const totals = await db.onReplica(() => inject(Reports).totals(month));
```

Every query inside, from any service, goes to a replica, each taking its turn.
So do `stream()` and transactions with `readOnly`. Any other `transaction()` runs
on the primary, with all of its queries.

- A replica may be a moment behind. Don't read there what must show a write
  that just happened, such as the page after a form is saved.
- A write inside `onReplica()` throws, also without replicas, so that it fails
  in development rather than in production.
- A replica that can't be reached is left alone for 10 seconds, and the others,
  or the primary, take its reads. Replicas don't affect readiness.
- Each has a pool of its own, of up to `max` connections. Metrics name them
  `postgres-replica-1` and so on.

## Exclusive jobs

`provideJobLock()` provides the `JOB_LOCK` that jobs with `exclusive: true`
need:

```ts
providers: [
  provideDatabase(),
  provideJobLock({ ttl: '30s' }),
  provideJob({
    name: 'report',
    schedule: { cron: '0 6 * * *' },
    exclusive: true,
    run,
  }),
];
```

## Locks

`provideLockTable()` provides the `postgres` backend for core's
[`Locks`](../core#locks) and `provideLeaderTask()`:

```ts
providers: [provideDatabase(), provideLocks(), provideLockTable()];
```

```yaml
locks:
  backend: postgres
```

Locks are rows of the table `tessellation_locks`, made when first used. Unlike
advisory locks they hold no connection, and they work behind PgBouncer. They
don't take part in transactions.

## Job queues

`provideQueues()` keeps the jobs of core's [`defineQueue()`](../core#job-queues)
in this database, without Redis, in the tables `tessellation_jobs`,
`tessellation_job_waits` and `tessellation_job_steps`. It creates them on start:

```ts
providers: [
  provideDatabase(),
  provideQueues(),
  provideWorker({
    queue: Receipts,
    run: ({ data }) => inject(Mailer).sendReceipt(data.orderId),
  }),
];
```

Workers in every instance share the work, and `NOTIFY` tells them of new jobs at
once. That uses one connection more than the pool's: set `queues.notify: false`
behind PgBouncer in transaction mode, and they look every `pollInterval`
instead. A database user that may not create tables needs them made once, by
starting the application with one that may.

For jobs on a schedule, use core's `provideJob()` with
[`provideJobLock()`](#exclusive-jobs).

## Topics

`provideTopics()` provides the `postgres` topic backend. With
`topics.backend: postgres`, the values published to a core `defineTopic()`
topic reach its subscribers on every instance, through `LISTEN` and `NOTIFY`,
without Redis:

```ts
providers: [provideDatabase(), provideTopics()];
```

```yaml
topics:
  backend: postgres
```

- It takes one connection more than the pool's `max`, and a direct one:
  PgBouncer cannot `LISTEN` in transaction mode.
- A value reaches the instances connected when it is published. An instance
  that lost its connection connects again but misses what was published
  meanwhile.
- `publish()` does not wait for the transaction it is called in.
- Applications that share a database each need their own
  `provideTopics({ prefix })`, unless they share topics.
- `NOTIFY` makes commits that notify wait for each other, so prefer Redis for
  thousands of values a second.

## Testing

`testDatabase()` starts an empty PostgreSQL database inside the test process,
with [PGlite](https://pglite.dev), so tests need no server and no Docker:

```sh
pnpm add -D @electric-sql/pglite @electric-sql/pglite-socket
```

```ts
import {
  type TestDatabase,
  testDatabase,
} from '@tessellation/postgres/testing';

let database: TestDatabase;
beforeAll(async () => {
  database = await testDatabase();
}, 60_000);
afterAll(() => database[Symbol.asyncDispose]());

it('lists projects', async () => {
  await using running = await createTestApplication({
    ...app,
    config: { postgres: { ...database.settings, migrations: 'migrations' } },
  });
  // ...
  await database.exec('truncate projects cascade');
});
```

- It takes a second or two to start, and more than five on a busy CI server.
  Start one for a whole file, and give the hook more time than its default, as
  here.
- `settings` has the `url`, one connection (`max: 1`), and
  `checkSchema: 'fail'`, so a test fails when a table has no migration.
- All connections share one session. What depends on several of them, such as
  two transactions that wait for each other, needs a real server.
- `testDatabase({ extensions })` takes
  [extensions of PGlite](https://pglite.dev/extensions/).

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
started, since migrations need their own transactions. Queries share one connection
while it is open, so run tests that use it one at a time. Rows for tests and seed
scripts come from `factory()` in `@tessellation/orm`.

## Observability

With `provideMetrics()`: `db_query_duration_seconds`, `db_pool_connections`,
`db_transaction_retries_total` and `db_listener_up`, labelled with the `database`
name. `db_listener_up` is 1 while
the connection that listens for [topics](#topics) and queues is up. Alert when
it stays 0: the application is still ready and answers requests, but topics
don't reach other instances, and jobs wait for the next poll. The `outcome` of a
query is `success`, `error` or `interrupted`. With
`provideTracing()`: a span per query. Queries slower than `slowQuery` are logged
at warn. Each database adds a readiness check under its name.
