import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { backup, DatabaseSync, type StatementSync } from 'node:sqlite';

import {
  AsyncContext,
  type Histogram,
  inject,
  Logger,
  MetricsRegistry,
  Tracer,
} from '@tessellation/core';
import { PROVIDED_ENCRYPTION } from '@tessellation/core/integration';
import type {
  AnyTable,
  MigrationStatus,
  SchemaChange,
  SqlQuery,
} from '@tessellation/orm';
import {
  type BatchOptions,
  isSqlQuery,
  type SavepointStep,
  schemaChanges,
  SqlDatabase,
  transactionEnded,
} from '@tessellation/orm/dialect';

import type { SqliteSettings } from './config.js';
import { sqliteMigrator } from './migrations.js';
import { introspect } from './orm/introspect.js';
import { sqliteQueries } from './orm/query-dialect.js';
import { sqliteSchema } from './orm/schema-dialect.js';
import { defineDistances } from './orm/vectors.js';
import { toParameter } from './parameters.js';
import { iterateRows, readRows, returnsRows } from './read-rows.js';
import { sql } from './sql.js';

export interface QueryResult<Row> {
  readonly rows: Row[];
  /** Rows returned, or rows inserted, updated or deleted. */
  readonly rowCount: number;
  /** The rowid of the last row inserted, for a statement that returns no rows. */
  readonly lastInsertRowid: number | bigint | undefined;
}

/** How a transaction takes its lock: `immediate` (the default) takes the write lock at once, so it cannot fail later for want of it. */
export type TransactionMode = 'deferred' | 'immediate' | 'exclusive';

export interface TransactionOptions {
  mode?: TransactionMode;
}

const MODES = new Set<string>(['deferred', 'immediate', 'exclusive']);

interface Transaction {
  readonly savepoints: { count: number };
  lock: Promise<void>;
  done: boolean;
  readonly afterCommit: (() => unknown)[];
}

function taken<T>(rows: Iterator<T>, size: number): T[] {
  const batch: T[] = [];
  while (batch.length < size) {
    const next = rows.next();
    if (next.done === true) {
      break;
    }
    batch.push(next.value);
  }
  return batch;
}

function newTransaction(savepoints = { count: 0 }): Transaction {
  return {
    savepoints,
    lock: Promise.resolve(),
    done: false,
    afterCommit: [],
  };
}

const RETURNING = /\breturning\b/i;

/**
 * A SQLite database on `node:sqlite`, queried with `sql` templates. It holds
 * one connection: while a transaction runs, queries from outside it wait.
 *
 * ```ts
 * inject(Database).one<Recipe>(sql`select * from recipes where id = ${id}`);
 * ```
 */
export class SqliteDatabase
  extends SqlDatabase<Transaction>
  implements AsyncDisposable
{
  private readonly log: Logger;
  private readonly tracer = inject(Tracer);
  private readonly durations: Histogram;
  private readonly statements = new Map<string, StatementSync>();
  private db: DatabaseSync | undefined;
  private gate: Promise<void> = Promise.resolve();

  constructor(
    /** The database's config section, such as `sqlite`. */
    readonly name: string,
    private readonly settings: SqliteSettings,
  ) {
    super(
      new AsyncContext<Transaction>(`${name} transaction`),
      sqliteQueries,
      inject(PROVIDED_ENCRYPTION, { optional: true }),
    );
    this.log = inject(Logger).child(name);
    this.durations = inject(MetricsRegistry).histogram(
      'db_query_duration_seconds',
      'Database query duration in seconds, by operation.',
      { labels: ['database', 'operation', 'outcome'], unit: 's' },
    );
  }

  /** Runs a query and returns its rows and row count. */
  override async query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    if (!isSqlQuery(query)) {
      throw new TypeError('Database queries must be sql`...` templates.');
    }
    const transaction = this.ambient();
    if (transaction === undefined) {
      return this.exclusive(() => this.execute<Row>(query));
    }
    if (transaction.done) {
      throw transactionEnded();
    }
    return this.execute(query);
  }

  /**
   * Runs `fn` in a transaction, committed if it resolves and rolled back if
   * it throws. Every query inside uses it; nested calls create savepoints.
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
      const result = await this.exclusive(() => this.savepoint(pinned, fn));
      await this.runAfterCommit(pinned.afterCommit.splice(0));
      return result;
    }
    const mode = options.mode ?? 'immediate';
    if (!MODES.has(mode)) {
      throw new TypeError(
        `transaction() needs a mode of deferred, immediate or exclusive, not ${mode}.`,
      );
    }

    const transaction = newTransaction();
    const result = await this.committed(transaction, fn, mode);
    await this.runAfterCommit(transaction.afterCommit);
    return result;
  }

  private async committed<R>(
    transaction: Transaction,
    fn: () => Promise<R>,
    mode: TransactionMode,
  ): Promise<R> {
    const release = await this.acquire();
    try {
      return await this.transactions.run(transaction, async () => {
        this.execute(sql.unsafe(`begin ${mode}`));
        try {
          const result = await fn();
          this.execute(sql`commit`);
          return result;
        } catch (error) {
          if (this.connection.isTransaction) {
            this.execute(sql`rollback`);
          }
          throw error;
        }
      });
    } finally {
      transaction.done = true;
      release();
    }
  }

  /**
   * The query's rows as `read` makes them, `size` at a time. Between batches
   * other queries run, so rows written meanwhile may appear.
   */
  override async *batches<R>(
    query: SqlQuery,
    { size, read }: BatchOptions<R>,
  ): AsyncGenerator<R[], void, undefined> {
    const transaction = this.ambient();
    const turn = async <T>(fn: () => T): Promise<T> => {
      if (transaction?.done === true) {
        throw transactionEnded();
      }
      return transaction === undefined ? this.exclusive(fn) : fn();
    };
    const statement = await turn(() => this.connection.prepare(query.text));
    const rows = iterateRows(statement, query.values.map(toParameter));
    try {
      let full = true;
      while (full) {
        const batch = await turn(() => taken(rows, size));
        full = batch.length === size;
        yield await read(batch);
      }
    } finally {
      rows.return();
    }
  }

  protected afterCommitFailed(error: unknown): void {
    this.log.error('A function given to afterCommit() failed', { err: error });
  }

  protected async beginTest(): Promise<Transaction> {
    await this.exclusive(() => this.execute(sql`begin immediate`));
    return newTransaction();
  }

  protected async rollbackTest(): Promise<void> {
    await this.exclusive(() => {
      if (this.connection.isTransaction) {
        this.execute(sql`rollback`);
      }
    });
  }

  /** Opens the database, if it is not open yet. */
  open(): void {
    this.opened();
  }

  /** Whether the database answers a trivial query. */
  async ping(): Promise<boolean> {
    this.connection.prepare('select 1').get();
    return Promise.resolve(true);
  }

  /**
   * Copies the database to `path` while it stays in use; queries wait until
   * the copy is done. Resolves with the number of pages copied.
   */
  async backup(path: string): Promise<number> {
    return this.exclusive(async () => {
      mkdirSync(dirname(path), { recursive: true });
      return backup(this.connection, path);
    });
  }

  /**
   * Applies pending migrations from the `migrations` directory in name
   * order, each in a transaction unless it opts out: `.sql` files starting
   * with `-- tessellation: no-transaction`, or modules exporting
   * `transaction = false`. Modules export `up(db)` and may export `down(db)`.
   */
  async migrate(): Promise<string[]> {
    const directory = this.migrationsDirectory();
    return this.exclusive(async () =>
      sqliteMigrator(this.connection, this.log).migrate(directory),
    );
  }

  /**
   * Undoes the last `steps` applied migrations, newest first, with their
   * `down` steps. Refuses one without a `down`, or changed since it was applied.
   */
  async rollback(steps = 1): Promise<string[]> {
    const directory = this.migrationsDirectory();
    return this.exclusive(async () =>
      sqliteMigrator(this.connection, this.log).rollback(directory, steps),
    );
  }

  /** The state of each migration in the `migrations` directory, without applying any. */
  async migrationStatus(): Promise<MigrationStatus[]> {
    const directory = this.migrationsDirectory();
    return this.exclusive(async () =>
      sqliteMigrator(this.connection, this.log).status(directory),
    );
  }

  private migrationsDirectory(): string {
    const directory = this.settings.migrations;
    if (directory === undefined) {
      throw new Error(
        `The ${this.name} database has no migrations directory: set ${this.name}.migrations.`,
      );
    }
    return directory;
  }

  get schemaCheck(): 'off' | 'warn' | 'fail' {
    return this.settings.checkSchema;
  }

  /** How the database differs from the tables' definitions; empty when it matches. */
  async schemaChanges(tables: readonly AnyTable[]): Promise<SchemaChange[]> {
    return schemaChanges(tables, await introspect(this), sqliteSchema);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.exclusive(() => {
      this.close();
    });
  }

  private close(): void {
    const { db } = this;
    if (db === undefined) {
      return;
    }
    this.db = undefined;
    this.statements.clear();
    if (db.isOpen) {
      if (!this.settings.readOnly) {
        db.exec('pragma optimize');
      }
      db.close();
    }
  }

  private get connection(): DatabaseSync {
    return this.opened();
  }

  private opened(): DatabaseSync {
    if (this.db !== undefined) {
      return this.db;
    }
    const { path, readOnly } = this.settings;
    if (path === undefined) {
      throw new Error(
        `Set ${this.name}.path, or pass path to provideDatabase(): a database file, or :memory:.`,
      );
    }
    if (path !== ':memory:' && !readOnly) {
      mkdirSync(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path, {
      readOnly,
      timeout: this.settings.busyTimeout,
      enableForeignKeyConstraints: true,
    });
    if (!readOnly) {
      db.exec(`pragma journal_mode = ${this.settings.journalMode}`);
      db.exec(`pragma synchronous = ${this.settings.synchronous}`);
    }
    defineDistances(db);
    this.db = db;
    this.log.info('Opened', { path, readOnly });
    return db;
  }

  private async exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async acquire(): Promise<() => void> {
    const previous = this.gate;
    const turn: PromiseWithResolvers<void> = Promise.withResolvers();
    this.gate = turn.promise;
    await previous;
    return () => {
      turn.resolve();
    };
  }

  protected nested(outer: Transaction): Transaction {
    return newTransaction(outer.savepoints);
  }

  protected savepointStep(step: SavepointStep, name: SqlQuery): Promise<void> {
    if (step === 'savepoint') {
      this.execute(sql`savepoint ${name}`);
    } else if (step === 'rollback') {
      this.execute(sql`rollback to savepoint ${name}`);
    }
    if (step !== 'savepoint') {
      this.execute(sql`release savepoint ${name}`);
    }
    return Promise.resolve();
  }

  private execute<Row>(query: SqlQuery): QueryResult<Row> {
    const { text, values } = query;
    const operation = /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'UNKNOWN';
    const started = performance.now();
    return this.tracer.span(
      `db ${operation}`,
      (span) => {
        span.setAttribute('db.system', 'sqlite');
        span.setAttribute('db.operation.name', operation);
        span.setAttribute('db.query.text', text);
        let outcome = 'success';
        try {
          return this.run<Row>(text, values);
        } catch (error) {
          outcome = 'error';
          throw error;
        } finally {
          const elapsed = performance.now() - started;
          this.durations.observe(elapsed / 1000, {
            database: this.name,
            operation,
            outcome,
          });
          if (elapsed >= this.settings.slowQuery) {
            this.log.warn('Slow query', {
              durationMs: Math.round(elapsed),
              operation,
              query: text,
            });
          }
        }
      },
      { kind: 'client' },
    );
  }

  private run<Row>(text: string, values: readonly unknown[]): QueryResult<Row> {
    const statement = this.prepare(text);
    const parameters = values.map(toParameter);
    if (returnsRows(statement)) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the row type, as with the driver itself.
      const rows = readRows(statement, parameters, {
        writes: RETURNING.test(text),
      }) as Row[];
      return {
        rows,
        rowCount: rows.length,
        lastInsertRowid: undefined,
      };
    }
    const result = statement.run(...parameters);
    return {
      rows: [],
      rowCount: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  private prepare(text: string): StatementSync {
    const limit = this.settings.statementCache;
    const cached = this.statements.get(text);
    if (cached !== undefined) {
      this.statements.delete(text);
      this.statements.set(text, cached);
      return cached;
    }
    const statement = this.connection.prepare(text);
    if (limit > 0) {
      this.statements.set(text, statement);
      if (this.statements.size > limit) {
        const [oldest] = this.statements.keys();
        this.statements.delete(oldest);
      }
    }
    return statement;
  }
}
