# @tessellation/oracle

Oracle Database: a pooled client with injection-safe SQL templates, ambient
transactions, typed tables, migrations, readiness, metrics and tracing. It
needs Oracle Database 23ai or later and Node.js 26 or later, and none of
Oracle's client libraries: it runs on
[`oracledb`](https://github.com/oracle/node-oracledb) in its thin mode.

```sh
pnpm add @tessellation/core @tessellation/oracle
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
oracle:
  url: ${env:DATABASE_URL} # oracle://user:password@host:1521/service
  max: 20
  statementTimeout: 30s
  migrations: migrations
```

`connectString` with `user` and `password` takes the place of `url` for a
connect descriptor or a name in `tnsnames.ora`. Autonomous Database with mutual
TLS also needs its wallet, unpacked:

```yaml
oracle:
  connectString: orders_high
  user: app
  password: ${file:/run/secrets/oracle-password}
  configDirectory: /etc/wallet
  walletDirectory: /etc/wallet
  walletPassword: ${file:/run/secrets/wallet-password}
```

`schema` finds tables in another user's schema, for an application that connects
as a user with fewer rights than the owner.

For development, Oracle Database Free runs in a container:

```sh
docker run -p 1521:1521 -e ORACLE_PASSWORD=oracle -e APP_USER=app -e APP_USER_PASSWORD=app gvenzl/oracle-free:23-slim-faststart
```

## What differs from other databases

The code of an application is the same as with
[`@tessellation/postgres`](../postgres). Oracle itself differs in ways that can
surprise:

- **Empty text is null.** Inserting `''` into a column that is not nullable
  fails, and no row matches `where: { name: '' }`. Look for null instead.
- **Text has at most 4000 bytes** in a column. Define longer text as
  `text({ long: true })`, a `clob`, which can be searched with `like()` and
  compared with `eq()`, but not sorted or indexed.
- **Names are in upper case.** The table `order_lines` is Oracle's
  `ORDER_LINES`, as it is in SQL without quotes, and rows have their names in
  lower case again.
- **Changing the schema commits.** Statements such as `create table` are never
  part of a transaction, so they throw inside `transaction()`. See
  [migrations](#migrations) for what that means there.
- **Unique indexes take null as a value** when they have more columns: only one
  row can have `('acme', null)`.
- **Foreign keys** have no `on delete restrict`. It becomes Oracle's default,
  which refuses to delete a referenced row too.

## Queries

```ts
class Projects {
  private readonly db = inject(Database);

  search(owner: string, limit: number) {
    const byOwner = sql`owner = ${owner}`;
    return this.db.many<Project>(
      sql`select * from projects where ${byOwner} fetch first ${limit} rows only`,
    );
  }
}
```

Values in `sql` templates are always sent as parameters. `sql.identifier()`,
`sql.join()` and `sql.unsafe()` cover trusted dynamic parts. `query()` returns
`{ rows, rowCount }`; `many()`, `one()`, `first()` and `value()` are shortcuts.
`one()` and `value()` expect at most one row and throw on more; `first()` takes
the first of several.

Columns declared with more than 15 digits, such as `number(38)`, are read as
text, since a JavaScript number would round them. A `clob` is read as text, a
`blob` as a `Buffer` and `json` as its value.

A write returns columns with `returning()`, which says what to read them as:

```ts
const project = await db.one<{ id: number }>(
  sql`insert into projects (name) values (${name}) ${returning({ id: 'number' })}`,
);
```

Each connection keeps its last 100 statements ready to run again
(`preparedStatements`).

### Procedures

`out()` reads what a procedure or a PL/SQL block sets, and with `rows` the rows
of a cursor:

```ts
const invoice = await db.one<{ total: number; lines: Line[] }>(
  sql`begin billing.close(${orderId}, ${out('total', 'number')}, ${out('lines', 'rows')}); end;`,
);
```

## Transactions

```ts
await db.transaction(async () => {
  await inject(Projects).create(project);
  await inject(AuditLog).record('project created');
});
```

Every query inside `transaction()`, from any service, runs in the transaction.
Nested calls create savepoints. Options: `isolation`, either `read committed` or
`serializable`; `readOnly`, which reads what was committed when it began; and
`retries`, which reruns the function after a serialization failure or deadlock.

A query that fails undoes only itself, and the transaction goes on if the
function catches the error.

`afterCommit()` runs a function once the transaction it is called in has
committed, and never if it rolls back. It works
[as with PostgreSQL](../postgres#transactions). `autonomous()` runs one query
outside the transaction and commits it at once, for a record that has to stay
when the transaction rolls back:

```ts
await db.autonomous(sql`insert into attempts (login) values (${login})`);
```

## Interrupting queries

Inside [`interruptible()`](../core/README.md#interrupting-work), queries end when
the signal aborts, also those that services make:

```ts
r.get('/reports/yearly', {
  handler: ({ signal }) =>
    interruptible(signal, () => inject(Reports).yearly()),
});
```

The caller gets the signal's reason at once. Oracle is asked to stop the query,
and its connection goes back to the pool when it has.

- An interrupted write has written nothing. A statement that changes the schema,
  or a procedure that commits by itself, may still have done its work.
- A transaction rolls back, and isn't run again. When its work is done, it
  commits, and `afterCommit()` functions run to the end.
- Waiting for a free connection ends too.
- Oracle doesn't stop a query while it waits for a lock or in
  `dbms_session.sleep()`, only once the wait is over. Until then its connection
  stays in use. The same goes for `statementTimeout`.
- Taking jobs from a queue, and a migration that has begun, are never
  interrupted.

Outside a transaction, a write inside `interruptible()` takes a second round
trip, to commit it.

## Large results

`stream()` reads a result in batches of 1000 rows, or `batch`, rather than
holding all of it in memory:

```ts
for await (const order of db.from(orders).stream({ with: { lines: true } })) {
  await index.add(order);
}
```

Outside a transaction it holds one connection from the pool, and a transaction
of its own, until the loop ends, so every row comes from the same moment.

## Migrations

Files in `oracle.migrations` are applied on start, in name order, each once.
Instances that start together take turns, through a lock on the table
`tessellation_migrations_lock`. Startup fails if an applied file has changed:
add a new migration instead.

A migration is a module that exports `up` and, to be reversible, `down`, as
`generate` writes them; or a `.sql` file, which is forward only:

```ts
import type { MigrationContext } from '@tessellation/oracle';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(
    `alter table projects add (archived boolean default false not null)`,
  );
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(`alter table projects drop column archived`);
}
```

**Oracle can't undo half a migration.** It commits at every statement that
changes the schema, so a migration that fails keeps what came before. The error
says how many statements stayed. Undo those by hand, then start again. Keep
migrations small, with one change each where it matters.

A string may hold several statements, separated by semicolons. As in SQL\*Plus,
PL/SQL ends with a slash on a line of its own:

```sql
create table audit_log (id number(10) primary key, message varchar2(4000));

create or replace trigger audit_log_guard before update or delete on audit_log
begin
  raise_application_error(-20001, 'The audit log only grows.');
end;
/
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
- Keep `oracle.migrations` in the config files: the `tessellation db` command
  works on that directory. Where it's there, the application warns on start about
  migrations that the list leaves out, and `doctor` reports them.
- A database can go from the directory to the list and back. The program doesn't
  know the text of a module, though, so it can't tell when an applied one has
  changed.

`db.rollback(steps)` runs the `down` of the last `steps` migrations applied, and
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

`tessellation db generate <name>` writes the migration the
tables need, and `check` tells whether one is missing
([commands](../orm#migrations)). Both build the existing migrations first, in the
schema of a user made for this alone, whose schema has to be empty and is
emptied again afterwards. Name it with `--url` or `ORACLE_SCRATCH_URL`:

```sql
create user scratch identified by scratch quota unlimited on users;
grant db_developer_role to scratch;
```

```sh
ORACLE_SCRATCH_URL=oracle://scratch:scratch@localhost:1521/FREEPDB1 \
  pnpm exec tessellation db generate create_projects
```

Oracle changes the type of a column in place only to make it wider. For any other
change `generate` adds a new column, copies the values, drops the old one and
builds its indexes again. Foreign keys to it from other tables have to be added
again by hand; a comment in the migration warns of that.

With `provideDatabase({ tables })`, the database is compared with the tables on
start: differences are logged at warn, or fail the start with
`checkSchema: fail`.

`.index()` on a `vector()` column does nothing, because Oracle keeps vector
indexes in memory that an administrator has to set aside. `nearest()` compares
every row, or uses the index if a migration of your own makes one.

## Job queues

`provideQueues()` keeps the jobs of core's [`defineQueue()`](../core#job-queues)
in this database, in the tables `tessellation_jobs`, `tessellation_job_waits`
and `tessellation_job_steps`. It creates them on start:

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

Workers in every instance share the work. A worker in the instance that adds a
job runs it at once. Those in other instances find it within
`queues.pollInterval`, 5 seconds by default, because Oracle has no notifications
that need no extra privileges. A database user that may not create tables needs
them made once, by starting the application with one that may.

A job's `key` has at most 4000 bytes.

## Exclusive jobs and locks

`provideJobLock()` provides the `JOB_LOCK` that jobs with `exclusive: true`
need, and `provideLockTable()` the `oracle` backend for core's
[`Locks`](../core#locks) and `provideLeaderTask()`:

```ts
providers: [
  provideDatabase(),
  provideJobLock({ ttl: '30s' }),
  provideLocks(),
  provideLockTable(),
];
```

```yaml
locks:
  backend: oracle
```

Both keep rows in a table, made when first used, and take no part in
transactions.

## Several databases

`Database` is configured under `oracle`. `defineDatabase(name)` defines another,
configured under its own section, with its own pool, transactions, migrations
and readiness check:

```ts
export const Reporting = defineDatabase('reporting');

providers: [provideDatabase(), provideDatabase(Reporting, { max: 5 })];

const rows = await inject(Reporting).many(sql`select * from daily_totals`);
```

## Testing

`testTransaction()` opens a transaction that every query joins, so a test can
write freely and `rollback()` undoes it all. It works
[as with PostgreSQL](../postgres#testing). Outside one, give each test file a
user of its own: that is Oracle's way to have an empty schema.

## Observability

With `provideMetrics()`: `db_query_duration_seconds`, `db_pool_connections` and
`db_transaction_retries_total`, labelled with the `database` name. With
`provideTracing()`: a span per query. Queries slower than `slowQuery` are logged
at warn. Each database adds a readiness check under its name.
