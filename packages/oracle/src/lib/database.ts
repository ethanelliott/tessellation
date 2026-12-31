import {
  AsyncContext,
  currentSignal,
  inject,
  Logger,
  Tracer,
  uninterruptible,
} from '@tessellation/core';
import {
  connectWithRetries,
  PROVIDED_ENCRYPTION,
} from '@tessellation/core/integration';
import type {
  AnyTable,
  MigrateOptions,
  Migrations,
  MigrationStatus,
  SchemaChange,
  SqlQuery,
} from '@tessellation/orm';
import {
  type BatchOptions,
  isSqlQuery,
  type Migrator,
  type SavepointStep,
  schemaChanges,
  SqlDatabase,
  transactionEnded,
} from '@tessellation/orm/dialect';
import type oracledb from 'oracledb';

import { bindOf } from './binds.js';
import type { OracleSettings } from './config.js';
import { Connections } from './connections.js';
import { commit, inTurn, wasInterrupted } from './interruption.js';
import { oracleMigrator } from './migrations.js';
import { introspect } from './orm/introspect.js';
import { oracleQueries } from './orm/query-dialect.js';
import { oracleSchema } from './orm/schema-dialect.js';
import { POOLS } from './pools.js';
import { type FinishedQuery, QueryLog } from './query-log.js';
import {
  type AnyRow,
  fetchTypeOf,
  type QueryResult,
  resultOf,
} from './results.js';
import { rowBatches } from './row-batches.js';
import {
  againAfterConflict,
  type Ignoring,
  isMerge,
  writeMany,
} from './row-writes.js';
import { createTables, type SchemaWork } from './schema-lock.js';
import { Sessions } from './sessions.js';
import { sql } from './sql.js';
import { TransactionRetries } from './transaction-retries.js';
import {
  commitsAnyway,
  type Transaction,
  transactionOn,
  type TransactionOptions,
} from './transaction.js';
import { checkVersion, OldDatabase } from './version.js';

const FETCHED_AT_ONCE = 500;

interface Statement {
  readonly transaction: Transaction | undefined;
  readonly text: string;
}

/**
 * An Oracle Database connection pool, queried with `sql` templates.
 *
 * ```ts
 * inject(Database).one<Project>(sql`select * from projects where id = ${id}`);
 * ```
 */
export class OracleDatabase
  extends SqlDatabase<Transaction>
  implements AsyncDisposable
{
  private readonly connections: Connections;
  private readonly sessions: Sessions;
  private readonly log: Logger;
  private readonly tracer = inject(Tracer);
  private readonly queries: QueryLog;
  private readonly retries: TransactionRetries;

  constructor(
    /** The database's config section, such as `oracle`. */
    readonly name: string,
    private readonly settings: OracleSettings,
    private readonly migrations?: Migrations,
  ) {
    super(
      new AsyncContext<Transaction>(`${name} transaction`),
      oracleQueries,
      inject(PROVIDED_ENCRYPTION, { optional: true }),
    );
    this.log = inject(Logger).child(name);
    this.queries = new QueryLog(this.log, settings.slowQuery);
    this.retries = new TransactionRetries(name, this.log);
    this.connections = new Connections(settings);
    this.sessions = new Sessions(this.connections, this.log);
    inject(POOLS).add({ name, connections: this.connections });
  }

  /**
   * Runs a query and returns its rows and row count. Rows have Oracle's
   * upper-case column names in lower case, and those quoted in the query as
   * they are: `select id, created_at as "createdAt" from orders`.
   */
  override async query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    return this.queryIn(this.ambient(), query);
  }

  /**
   * Runs a query on another connection than the transaction the running code
   * is in, and commits it at once: for a record that stays when the
   * transaction rolls back.
   */
  async autonomous<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    return this.queryIn(undefined, query);
  }

  private async queryIn<Row>(
    transaction: Transaction | undefined,
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    if (!isSqlQuery(query)) {
      throw new TypeError('Database queries must be sql`...` templates.');
    }
    const run = async (): Promise<QueryResult<AnyRow>> =>
      this.observed(
        { transaction, text: query.text },
        (connection, autoCommit) => this.send(query, connection, autoCommit),
      );
    const result = isMerge(query.text)
      ? await againAfterConflict(run)
      : await run();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the row type, as with the driver itself.
    return result as QueryResult<Row>;
  }

  /**
   * Runs statements that write one row each and have the same text, all or
   * none of them, in one round trip. With `ignoring`, skips the rows that
   * another has the values of, in its `conflict` columns or in any unique ones.
   */
  async writeRows(
    queries: readonly SqlQuery[],
    ignoring?: Ignoring,
  ): Promise<QueryResult<AnyRow>> {
    const [first] = queries;
    if (queries.length === 0) {
      return { rows: [], rowCount: 0 };
    }
    if (queries.length === 1 && ignoring === undefined) {
      return this.query<AnyRow>(first);
    }
    const write = async (): Promise<QueryResult<AnyRow>> =>
      this.transaction(() =>
        this.observed(
          { transaction: this.ambient(), text: first.text },
          (connection) => writeMany(connection, queries, ignoring),
        ),
      );
    return isMerge(first.text) ? againAfterConflict(write) : write();
  }

  private async send(
    query: SqlQuery,
    connection: oracledb.Connection,
    autoCommit: boolean,
  ): Promise<QueryResult<AnyRow>> {
    return resultOf(
      query,
      await connection.execute(query.text, query.values.map(bindOf), {
        autoCommit,
        fetchArraySize: FETCHED_AT_ONCE,
        fetchTypeHandler: fetchTypeOf,
      }),
    );
  }

  private async observed<R>(
    statement: Statement,
    run: (connection: oracledb.Connection, autoCommit: boolean) => Promise<R>,
  ): Promise<R> {
    const { text } = statement;
    const operation = /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'UNKNOWN';
    const started = performance.now();
    return this.tracer.span(
      `db ${operation}`,
      async (span) => {
        span.setAttribute('db.system', 'oracle');
        span.setAttribute('db.operation.name', operation);
        span.setAttribute('db.query.text', text);
        let outcome: FinishedQuery['outcome'] = 'success';
        try {
          return await this.connected(statement, run);
        } catch (error) {
          outcome = wasInterrupted(error) ? 'interrupted' : 'error';
          throw error;
        } finally {
          this.queries.finished({
            database: this.name,
            operation,
            text,
            outcome,
            durationMs: performance.now() - started,
          });
        }
      },
      { kind: 'client' },
    );
  }

  private async connected<R>(
    { transaction, text }: Statement,
    run: (connection: oracledb.Connection, autoCommit: boolean) => Promise<R>,
  ): Promise<R> {
    if (transaction?.done === true) {
      throw transactionEnded();
    }
    if (transaction !== undefined) {
      if (commitsAnyway(text)) {
        throw new Error(
          'Oracle commits the transaction at a statement that changes the schema, so run it outside transaction().',
        );
      }
      const { connection } = transaction;
      return inTurn(connection, () => run(connection, false));
    }
    return this.sessions.use(run);
  }

  /**
   * The query's rows as `read` makes them, `size` at a time. Outside a
   * transaction, it holds a connection and a serializable transaction of its own
   * until the last batch, so queries `read` makes see the same moment.
   */
  override async *batches<R>(
    query: SqlQuery,
    options: BatchOptions<R>,
  ): AsyncGenerator<R[], void, undefined> {
    const ambient = this.ambient();
    const transaction =
      ambient ?? (await this.sessions.begin({ isolation: 'serializable' }));
    try {
      yield* rowBatches(
        {
          connection: transaction.connection,
          log: this.log,
          inside: (fn) => this.transactions.run(transaction, fn),
        },
        query,
        options,
      );
    } finally {
      if (ambient === undefined) {
        transaction.done = true;
        await this.sessions.leave(transaction.connection, true);
      }
    }
  }

  protected override async runAfterCommit(
    functions: readonly (() => unknown)[],
  ): Promise<void> {
    await uninterruptible(() => super.runAfterCommit(functions));
  }

  protected afterCommitFailed(error: unknown): void {
    this.log.error('A function given to afterCommit() failed', { err: error });
  }

  /** How the current schema differs from the tables' definitions; empty when it matches. */
  async schemaChanges(tables: readonly AnyTable[]): Promise<SchemaChange[]> {
    return schemaChanges(tables, await introspect(this), oracleSchema);
  }

  /**
   * Runs `fn` in a transaction, committed if it resolves and rolled back if
   * it throws. Every query inside uses it; nested calls create savepoints.
   * Statements that change the schema throw, since Oracle would commit what
   * came before them.
   */
  async transaction<R>(
    fn: () => Promise<R>,
    options: TransactionOptions = {},
  ): Promise<R> {
    const outer = this.transactions.get();
    if (outer !== undefined) {
      return this.savepoint(outer, fn);
    }
    const { pinned } = this;
    if (pinned !== undefined) {
      const result = await this.savepoint(pinned, fn);
      await this.runAfterCommit(pinned.afterCommit.splice(0));
      return result;
    }
    return this.retries.run(
      () => this.attempt(fn, options),
      options.retries ?? this.settings.transactionRetries,
    );
  }

  private async attempt<R>(
    fn: () => Promise<R>,
    options: TransactionOptions,
  ): Promise<R> {
    const transaction = await this.sessions.begin(options);
    const { connection } = transaction;
    let result: R;
    let committed = false;
    try {
      result = await this.transactions.run(transaction, fn);
      await commit(connection);
      committed = true;
    } finally {
      transaction.done = true;
      await this.sessions.leave(connection, !committed);
    }
    await this.runAfterCommit(transaction.afterCommit);
    return result;
  }

  protected async beginTest(): Promise<Transaction> {
    return this.sessions.begin({});
  }

  protected async rollbackTest({ connection }: Transaction): Promise<void> {
    try {
      await inTurn(connection, () => connection.rollback());
    } finally {
      await inTurn(connection, () => connection.close());
    }
  }

  protected nested(outer: Transaction): Transaction {
    return transactionOn(outer.connection, outer.savepoints);
  }

  protected async savepointStep(
    step: SavepointStep,
    name: SqlQuery,
  ): Promise<void> {
    if (step !== 'release') {
      await uninterruptible(() =>
        this.query(
          step === 'savepoint'
            ? sql`savepoint ${name}`
            : sql`rollback to savepoint ${name}`,
        ),
      );
    }
  }

  async connect(log: Logger, signal?: AbortSignal): Promise<void> {
    await connectWithRetries(
      async () => ({ version: checkVersion(await this.version()) }),
      {
        to: 'Oracle Database',
        attempts: this.settings.connectAttempts,
        log,
        signal,
        isFinal: (error) => error instanceof OldDatabase,
      },
    );
  }

  async createTables(
    last: string,
    statements: readonly string[],
  ): Promise<void> {
    const { rowCount } = await this.autonomous(sql`
      select 1 from all_tables where table_name = upper(${last})
        and owner = sys_context('userenv', 'current_schema')`);
    if (rowCount > 0) {
      return;
    }
    await createTables(this.schemaWork(), statements);
  }

  private async version(): Promise<string> {
    const connection = await this.connections.connect();
    try {
      return connection.oracleServerVersionString;
    } finally {
      await connection.close();
    }
  }

  /** Whether the database answers. */
  async ping(): Promise<boolean> {
    if (this.pinned !== undefined) {
      const { connection } = this.pinned;
      await inTurn(connection, () => connection.ping());
      return true;
    }
    const connection = await this.connections.connect();
    try {
      await connection.ping();
      return true;
    } finally {
      await connection.close();
    }
  }

  /**
   * Applies the pending `migrations`, of a directory or in code, in name
   * order: `.sql` files, or modules that export `up(db)` and may export
   * `down(db)`. Oracle commits at every statement that changes the schema, so
   * a migration that fails keeps what came before the statement that did.
   */
  async migrate(options: MigrateOptions = {}): Promise<string[]> {
    return this.migrator(options).migrate(this.migrationSource());
  }

  /**
   * Undoes the last `steps` applied migrations, newest first, with their
   * `down` steps. Refuses one without a `down`, or changed since it was applied.
   */
  async rollback(steps = 1): Promise<string[]> {
    return this.migrator().rollback(this.migrationSource(), steps);
  }

  /** The state of each of the `migrations`, without applying any. */
  async migrationStatus(): Promise<MigrationStatus[]> {
    return this.migrator().status(this.migrationSource());
  }

  /** Whether there is a `migrations` directory, or migrations in code. */
  get hasMigrations(): boolean {
    return (this.migrations ?? this.settings.migrations) !== undefined;
  }

  private migrationSource(): string | Migrations {
    const source = this.migrations ?? this.settings.migrations;
    if (source === undefined) {
      throw new Error(
        `The ${this.name} database has no migrations directory: set ${this.name}.migrations.`,
      );
    }
    return source;
  }

  private migrator(options: MigrateOptions = {}): Migrator {
    return oracleMigrator({
      ...this.schemaWork(),
      signal: currentSignal(options.signal),
    });
  }

  private schemaWork(): SchemaWork {
    return {
      connect: () => this.connections.separate(),
      log: this.log,
      lockTimeout: this.settings.migrationLockTimeout,
    };
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.connections.close();
  }

  get schemaCheck(): 'off' | 'warn' | 'fail' {
    return this.settings.checkSchema;
  }
}
