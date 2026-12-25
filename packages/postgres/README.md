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

`db.rollback(steps)` runs the `down` of the last `steps` migrations
applied, newest first, and forgets them. It refuses one whose file changed or
that has no `down`.

`db.migrationStatus()` reports each migration without applying any.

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

`tessellation-postgres generate <name> --schema <module>` writes the migration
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

Background jobs without Redis. They are rows in the table `tessellation_jobs`,
which `provideQueues()` creates on start with `tessellation_job_waits`:

```ts
export const Receipts = defineQueue<{ orderId: string }>('receipts');

providers: [
  provideDatabase(),
  provideQueues(),
  provideWorker({
    queue: Receipts,
    run: ({ data, signal }) =>
      inject(Mailer).sendReceipt(data.orderId, { signal }),
    concurrency: 5,
  }),
];
```

A job added in a transaction is added when it commits, and not at all when it
rolls back. This makes the queue a transactional outbox: an order and its
receipt cannot come apart.

```ts
await db.transaction(async () => {
  await db.from(orders).insert(order);
  await inject(Receipts).add({ orderId: order.id });
});
```

`add(data, options)` returns the job's id. `addMany()` adds many in one query.

| Option          | Default | Meaning                                                                         |
| --------------- | ------- | ------------------------------------------------------------------------------- |
| `attempts`      | `5`     | Times to run the job before it fails for good                                   |
| `backoff`       | `5s`    | Pause before the second attempt; doubles before each later one, up to an hour   |
| `delay`/`runAt` |         | Run it later                                                                    |
| `priority`      | `0`     | Higher runs first; jobs with the same priority run in order                     |
| `key`           |         | Add it only when no unfinished job has this key; `add()` then returns undefined |
| `after`         |         | Run it once these jobs are done: see [below](#jobs-after-other-jobs)            |

`defineQueue(name, { attempts, backoff })` sets both for the whole queue.

### Workers

- `run` runs in the injection context, with the job's `data`, `id`, `attempt`
  (1 first) and a `signal`. Its logs and spans continue those of the code that
  added the job.
- Throw to fail the attempt; throw `UnrecoverableError` to skip retries.
- On shutdown the `signal` aborts and running jobs are awaited. A job that
  passes it on and stops goes back to the queue without using up an attempt.
- When an instance dies, others take its jobs back after `lockDuration`. A job
  can therefore run twice: make `run` safe to repeat, or, when all it does is
  write to the same database, set `transaction: true`. The job then runs in a
  transaction that also marks it done, so its writes happen exactly once.

### Jobs after other jobs

`after` names jobs, of any queue, that have to be done first. `results()` then
gives what they returned:

```ts
await db.transaction(async () => {
  const parts = await inject(Resizes).addMany(
    sizes.map((size) => ({ data: { image, size } })),
  );
  await inject(Publishes).add({ image }, { after: parts });
});

provideWorker({
  queue: Publishes,
  run: async ({ data, results }) => publish(data.image, await results()),
});
```

A chain is a job after a job after a job. When one fails for good, those after
it stay `waiting`: `retry()` it to go on, or `remove()` it, which removes them
too. Cleaning it up after `keepFailed` does the same.

### Looking after a queue

```ts
const queue = inject(Receipts);
await queue.counts(); // { waiting, ready, delayed, active, done, failed }
await queue.failed(); // the latest failures, with their errors
await queue.retry(id); // or retryFailed()
await queue.remove(id);
await queue.get(id); // state, attempt, result, error
```

With `provideMetrics()`: `queue_job_duration_seconds` and
`postgres_queue_jobs`, by queue and state.

### Queue settings

| Setting        | Default | Meaning                                                         |
| -------------- | ------- | --------------------------------------------------------------- |
| `workers`      | `true`  | Run workers in this instance                                    |
| `notify`       | `true`  | Learn of new jobs at once, through `NOTIFY`, instead of polling |
| `pollInterval` | `5s`    | How often an idle worker looks for jobs nothing announced       |
| `lockDuration` | `30s`   | How long before others take back the jobs of a dead instance    |
| `keepDone`     | `1d`    | How long to keep jobs that succeeded                            |
| `keepFailed`   | `30d`   | How long to keep jobs that failed for good                      |

They go under `queues`. Instances with workers use one connection more than the
pool's for `LISTEN`; set `notify: false` behind PgBouncer in transaction mode.
A database user that may not create tables needs the table made for it once, by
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
started, since migrations need their own transactions. Queries share one connection while it is open, so run tests that use it one at a time. Rows for tests
and seed scripts come from `factory()` in `@tessellation/orm`.

## Observability

With `provideMetrics()`: `db_query_duration_seconds` and `db_pool_connections`,
labelled with the `database` name. With `provideTracing()`: a span per query.
Queries slower than `slowQuery` are logged at warn. Each database adds a
readiness check under its name.
