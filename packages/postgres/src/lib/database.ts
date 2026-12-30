import { AsyncContext, inject, Logger, Tracer } from '@tessellation/core';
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
import pg from 'pg';

import { poolOptions, type PostgresSettings } from './config.js';
import { cursorBatches, type CursorConnection } from './cursor-batches.js';
import { postgresMigrator } from './migrations.js';
import { introspect } from './orm/introspect.js';
import { postgresQueries } from './orm/query-dialect.js';
import { postgresSchema } from './orm/schema-dialect.js';
import { POOLS } from './pools.js';
import { isStalePlan, PreparedStatements } from './prepared-statements.js';
import { QueryLog } from './query-log.js';
import { type NamedPool, refuseWrite, Replicas } from './replicas.js';
import { sql } from './sql.js';
import { TransactionRetries } from './transaction-retries.js';
import {
  ABORTED,
  sqlState,
  type Transaction,
  transactionOn,
  type TransactionOptions,
} from './transaction.js';

export interface QueryResult<Row> {
  readonly rows: Row[];
  /** Rows inserted, updated, deleted or returned. */
  readonly rowCount: number;
}

/**
 * A PostgreSQL connection pool, queried with `sql` templates.
 *
 * ```ts
 * inject(Database).one<Project>(sql`select * from projects where id = ${id}`);
 * ```
 */
export class PostgresDatabase
  extends SqlDatabase<Transaction>
  implements AsyncDisposable
{
  readonly pool: pg.Pool;
  private readonly log: Logger;
  private readonly tracer = inject(Tracer);
  private readonly queries: QueryLog;
  private readonly replicas: Replicas;
  private readonly reading: AsyncContext<boolean>;
  private readonly retries: TransactionRetries;
  private cursors = 0;
  private readonly prepared: PreparedStatements;

  constructor(
    /** The database's config section, such as `postgres`. */
    readonly name: string,
    private readonly settings: PostgresSettings,
    private readonly migrations?: Migrations,
  ) {
    super(
      new AsyncContext<Transaction>(`${name} transaction`),
      postgresQueries,
      inject(PROVIDED_ENCRYPTION, { optional: true }),
    );
    this.log = inject(Logger).child(name);
    this.prepared = new PreparedStatements(settings.preparedStatements);
    this.queries = new QueryLog(this.log, settings.slowQuery);
    this.reading = new AsyncContext(`${name} replica`);
    this.pool = this.openPool(name);
    this.replicas = new Replicas(
      this,
      settings.replicas.map((url, index) => {
        const replica = `${name}-replica-${index + 1}`;
        return { name: replica, pool: this.openPool(replica, url) };
      }),
      this.log,
    );
    this.retries = new TransactionRetries(name, this.log);
  }

  /** Runs a query and returns its rows and row count. */
  override async query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    if (!isSqlQuery(query)) {
      throw new TypeError('Database queries must be sql`...` templates.');
    }
    const result = await this.execute(query);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the row type, as with pg itself.
    return { rows: result.rows as Row[], rowCount: result.rowCount ?? 0 };
  }

  /**
   * Runs `fn` with the queries it makes going to a read replica, from any
   * service, so that they take no work of the primary's. Replicas may be a
   * moment behind it: keep away what must see a write that just happened.
   *
   * ```ts
   * const totals = await db.onReplica(() => inject(Reports).totals(month));
   * ```
   *
   * Transactions with `readOnly` go to a replica too, and others to the
   * primary with every query inside. Without `replicas`, or when none can be
   * reached, everything goes to the primary.
   */
  async onReplica<R>(fn: () => Promise<R>): Promise<R> {
    return this.reading.run(true, fn);
  }

  private async execute(query: SqlQuery): Promise<pg.QueryResult> {
    const { text } = query;
    const operation = /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'UNKNOWN';
    const started = performance.now();

    return this.tracer.span(
      `db ${operation}`,
      async (span) => {
        span.setAttribute('db.system', 'postgresql');
        span.setAttribute('db.operation.name', operation);
        span.setAttribute('db.query.text', text);
        let outcome: 'success' | 'error' = 'success';
        const transaction = this.ambient();
        let database = transaction?.name ?? this.name;
        try {
          if (transaction?.done === true) {
            throw transactionEnded();
          }
          if (this.onReplicas) {
            refuseWrite(operation);
            if (transaction === undefined) {
              const connection = await this.replicas.connect();
              database = connection.name;
              return await this.sendOnce(query, connection.client);
            }
          }
          return await this.send(query, transaction?.client);
        } catch (error) {
          outcome = 'error';
          if (transaction !== undefined && sqlState(error) !== ABORTED) {
            transaction.failure = error;
          }
          throw error;
        } finally {
          this.queries.finished({
            database,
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

  private get onReplicas(): boolean {
    return this.reading.get() === true && this.transactions.get() === undefined;
  }

  private async sendOnce(
    query: SqlQuery,
    client: pg.PoolClient,
  ): Promise<pg.QueryResult> {
    let failed = true;
    try {
      const result = await this.send(query, client);
      failed = false;
      return result;
    } finally {
      client.release(failed);
    }
  }

  /**
   * The query's rows as `read` makes them, `size` at a time, through a
   * cursor. Outside a transaction, it holds a connection and a transaction of
   * its own until the last batch, and every batch sees the same snapshot.
   */
  override async *batches<R>(
    query: SqlQuery,
    options: BatchOptions<R>,
  ): AsyncGenerator<R[], void, undefined> {
    const ambient = this.ambient();
    if (ambient !== undefined) {
      yield* cursorBatches(this.cursorOn(ambient), query, options);
      return;
    }
    const own = await this.begin(true);
    try {
      yield* cursorBatches(this.cursorOn(own), query, options);
    } finally {
      own.done = true;
      await this.rollbackTest(own);
    }
  }

  private cursorOn(transaction: Transaction): CursorConnection {
    return {
      cursor: sql.identifier(`stream_${(this.cursors += 1)}`),
      inside: (fn) => this.transactions.run(transaction, fn),
      query: (query) => this.query(query),
      usable: () => !transaction.done && transaction.failure === undefined,
    };
  }

  protected afterCommitFailed(error: unknown): void {
    this.log.error('A function given to afterCommit() failed', { err: error });
  }

  private async send(
    { text, values }: Pick<SqlQuery, 'text' | 'values'>,
    client: pg.PoolClient | undefined,
  ): Promise<pg.QueryResult> {
    const name = this.prepared.nameOf(text, values);
    const statement = {
      text,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- pg reads the values without changing them.
      values: values as unknown[],
    };
    if (name === undefined) {
      return (client ?? this.pool).query(statement);
    }
    try {
      return await (client ?? this.pool).query({ ...statement, name });
    } catch (error) {
      if (!isStalePlan(error)) {
        throw error;
      }
      this.prepared.renew(text);
      if (client !== undefined) {
        throw error;
      }
      return this.pool.query(statement);
    }
  }

  /** How the current schema differs from the tables' definitions; empty when it matches. */
  async schemaChanges(tables: readonly AnyTable[]): Promise<SchemaChange[]> {
    return schemaChanges(tables, await introspect(this), postgresSchema);
  }

  /**
   * Runs `fn` in a transaction, committed if it resolves and rolled back if
   * it throws. Every query inside uses it; nested calls create savepoints. A
   * failed query makes PostgreSQL roll the whole transaction back, so this
   * throws even if `fn` catches the error, unless a nested call contained it.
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

  protected async beginTest(): Promise<Transaction> {
    return this.begin(false);
  }

  private async begin(readOnly: boolean): Promise<Transaction> {
    const transaction = await this.openTransaction(readOnly);
    try {
      await transaction.client.query('begin');
    } catch (error) {
      transaction.client.release(true);
      throw error;
    }
    return transaction;
  }

  private async openTransaction(readOnly: boolean): Promise<Transaction> {
    return transactionOn(
      readOnly && this.onReplicas
        ? await this.replicas.connect()
        : { name: this.name, client: await this.pool.connect() },
    );
  }

  private openPool(
    name: string,
    url?: PostgresSettings['replicas'][number],
  ): pg.Pool {
    const pool = new pg.Pool(poolOptions(this.settings, url));
    pool.on('error', (error) =>
      this.log.error('Idle connection failed', { database: name, err: error }),
    );
    const failed = (error: Error): void => {
      this.log.warn('Connection in use failed', { database: name, err: error });
    };
    pool.on('acquire', (client) => client.on('error', failed));
    pool.on('release', (_error, client) => client.off('error', failed));
    const named: NamedPool = { name, pool };
    inject(POOLS).add(named);
    return pool;
  }

  protected async rollbackTest(transaction: Transaction): Promise<void> {
    try {
      await transaction.client.query('rollback');
    } finally {
      transaction.client.release();
    }
  }

  private async attempt<R>(
    fn: () => Promise<R>,
    options: TransactionOptions,
  ): Promise<R> {
    const transaction = await this.openTransaction(options.readOnly === true);
    const result = await this.committed(transaction, fn, options);
    await this.runAfterCommit(transaction.afterCommit);
    return result;
  }

  private async committed<R>(
    transaction: Transaction,
    fn: () => Promise<R>,
    options: TransactionOptions,
  ): Promise<R> {
    let broken = false;
    try {
      return await this.transactions.run(transaction, async () => {
        const mode = [
          options.isolation === undefined
            ? ''
            : `isolation level ${options.isolation}`,
          options.readOnly === true ? 'read only' : '',
        ]
          .filter((part) => part !== '')
          .join(' ');
        await this.query(sql`${sql.unsafe(`begin ${mode}`.trim())}`);
        try {
          const result = await fn();
          await this.commit(transaction);
          return result;
        } catch (error) {
          try {
            await this.query(sql`rollback`);
          } catch (rollbackError) {
            this.log.warn('Rollback failed; discarding the connection', {
              err: rollbackError,
            });
            broken = true;
          }
          throw error;
        }
      });
    } finally {
      transaction.done = true;
      transaction.client.release(broken);
    }
  }

  private async commit(transaction: Transaction): Promise<void> {
    const { command } = await this.execute(sql`commit`);
    if (command === 'ROLLBACK') {
      throw new Error(
        'The transaction was rolled back, because a query in it failed and the error was caught. Run a query that may fail in a nested transaction().',
        { cause: transaction.failure },
      );
    }
  }

  protected nested(outer: Transaction): Transaction {
    return transactionOn(outer, outer.savepoints);
  }

  protected async savepointStep(
    step: SavepointStep,
    name: SqlQuery,
  ): Promise<void> {
    const statement = {
      savepoint: sql`savepoint ${name}`,
      release: sql`release savepoint ${name}`,
      rollback: sql`rollback to savepoint ${name}`,
    }[step];
    await this.query(statement);
  }

  async connect(log: Logger, signal?: AbortSignal): Promise<void> {
    await connectWithRetries(
      async () => {
        await this.ping();
        return {};
      },
      {
        to: 'PostgreSQL',
        attempts: this.settings.connectAttempts,
        log,
        signal,
      },
    );
  }

  /** Whether the database answers a trivial query. */
  async ping(): Promise<boolean> {
    await (this.pinned?.client ?? this.pool).query('select 1');
    return true;
  }

  /**
   * Applies the pending `migrations`, of a directory or in code, in name
   * order, each in a transaction unless it opts out: `.sql` files starting
   * with `-- tessellation: no-transaction`, or modules exporting
   * `transaction = false`. Modules export `up(db)` and may export `down(db)`.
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
    return postgresMigrator({
      ...options,
      pool: this.pool,
      log: this.log,
      lockTimeout: this.settings.migrationLockTimeout,
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.all([this.pool.end(), this.replicas.end()]);
  }

  get schemaCheck(): 'off' | 'warn' | 'fail' {
    return this.settings.checkSchema;
  }
}
