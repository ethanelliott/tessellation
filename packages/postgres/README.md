# @tessellation/postgres

PostgreSQL for Tessellation, on `pg` (node-postgres): a pooled client with
injection-safe SQL templates, ambient transactions, migrations, readiness,
metrics and tracing.

```sh
pnpm add @tessellation/core @tessellation/postgres
```

Needs Node.js 26 or later.

```ts
await bootstrapApplication({
  providers: [
    provideHealthServer(),
    provideDatabase(), // before provideHttp(), so migrations finish first
    provideHttp({ routes: [projectRoutes] }),
  ],
});
```

```yaml
postgres:
  url: ${env:DATABASE_URL}
  # or host / port / database / user / password: ${file:/var/run/secrets/db/password}
  max: 20
  statementTimeout: 30s
  slowQuery: 500ms
  migrations: migrations
```

## Queries

```ts
class Projects {
  private readonly db = inject(Database);

  find(id: string) {
    return this.db.one<Project>(sql`select * from projects where id = ${id}`);
  }

  search(owner: string, limit: number) {
    const byOwner = sql`owner = ${owner}`;
    return this.db.many<Project>(
      sql`select * from projects where ${byOwner} limit ${limit}`,
    );
  }
}
```

Values in `sql` templates are always sent as parameters, never spliced into
the text, so they cannot inject SQL. Fragments compose (their parameters are
renumbered); `sql.identifier()`, `sql.join()` and `sql.unsafe()` cover
trusted dynamic parts. `query()` returns `{ rows, rowCount }`; `many()`,
`one()` and `value()` are shortcuts.

## Transactions

```ts
await db.transaction(async () => {
  await inject(Projects).create(project);
  await inject(AuditLog).record('project created'); // same transaction
});
```

Inside `transaction()`, every query, from any service, runs on the
transaction's connection (through an `AsyncContext`), so services do not need
to pass a client around. It commits when the function resolves and rolls back
when it throws. Nested calls create savepoints; nested calls started in
parallel run one after another. Await all work inside the function: a query
from work still running after the transaction ended throws instead of running
outside it. Options: `isolation`
(`read committed`, `repeatable read`, `serializable`), `readOnly` and
`retries`.

With `retries`, a transaction that fails with a serialization failure
(`40001`) or a deadlock (`40P01`) runs again from the start, after a short
jittered backoff; other errors are not retried. Use it with `serializable` and
`repeatable read`, where such failures are expected under contention. The
function runs again, so it must not have effects outside the database (send
the email after the transaction). `postgres.transactionRetries` sets the
default (0); nested transactions are retried with their outermost one.
`db_transaction_retries_total` counts retries by reason.

```ts
await db.transaction(() => transfer(from, to, amount), {
  isolation: 'serializable',
  retries: 3,
});
```

## Migrations

`.sql` files in `postgres.migrations` are applied on start, in name order, each
once and in its own transaction, recorded in `tessellation_migrations` and
guarded by an advisory lock so replicas starting together do not race.

- **Edited migrations are caught.** Each file's checksum is recorded; if an
  applied file changes, startup fails. Add a new migration instead. (Line
  endings do not count as changes.)
- **Statements that cannot run in a transaction**, such as
  `CREATE INDEX CONCURRENTLY`, go in a file of their own that starts with
  `-- tessellation: no-transaction`. If it fails, it runs again on the next
  start, so make it repeatable (`if not exists`).
- **Waiting replicas give up** after `postgres.migrationLockTimeout` (5m)
  rather than wait forever on a stuck migration.
- **`db.migrationStatus(directory)`** reports each migration as `applied`,
  `pending`, `changed` or `missing` (applied, but deleted), without applying
  anything.

```sql
-- tessellation: no-transaction
create index concurrently if not exists projects_owner on projects (owner);
```

## Lifecycle

- **Start:** connects (retrying with backoff, `connectAttempts`, for databases
  that are still starting), then applies [migrations](#migrations).
- **Readiness:** a `postgres` check, so instances that lose the database stop
  receiving traffic.
- **Shutdown:** the pool closes after HTTP requests have drained.

## Exclusive jobs

`provideJobLock()` provides the `JOB_LOCK` that jobs with `exclusive: true`
need, so they run on one replica at a time:

```ts
providers: [
  provideDatabase(),
  provideJobLock(), // or { ttl: '30s', table: 'job_locks' }
  provideJob({ name: 'report', schedule: '0 6 * * *', exclusive: true, run }),
];
```

Leases live in a table (`tessellation_job_locks`, created on first use) with
the latest scheduled time each job has started, so a replica whose timer
fires after the run already finished skips it too. A run renews its lease
every third of `ttl` (default 60 seconds); if an instance dies mid-run, the
job stays locked until the lease runs out. Lock queries hold no connection
during the run and stay outside the caller's transaction, so they also work
behind PgBouncer in transaction mode.

## Observability

With `provideMetrics()`: `db_query_duration_seconds` by operation (`SELECT`,
`INSERT`, ...) and outcome, and `db_pool_connections` by state (busy, idle,
waiting). With `provideTracing()`: a client span per query with the
parameterized text (values are never recorded). Queries slower than
`slowQuery` (default 1s) are logged at warn.

## Testing

The tests run against [PGlite](https://pglite.dev), PostgreSQL compiled to
WebAssembly, served over the Postgres wire protocol, so they need no database
server. Your app's tests can do the same.
