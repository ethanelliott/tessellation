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
import {
  type AnyTable,
  type MigrationStatus,
  Repository,
  type SchemaChange,
  type SqlQuery,
  type TestTransaction,
} from '@tessellation/orm';
import {
  atMostOne,
  isSqlQuery,
  schemaChanges,
} from '@tessellation/orm/dialect';

import type { SqliteSettings } from './config.js';
import { sqliteMigrator } from './migrations.js';
import { introspect } from './orm/introspect.js';
import { sqliteQueries } from './orm/query-dialect.js';
import { sqliteSchema } from './orm/schema-dialect.js';
import { toParameter } from './parameters.js';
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
}

function ended(): Error {
  return new Error(
    'This query belongs to a transaction that has already ended. Await all work inside transaction() before it returns.',
  );
}

/**
 * A SQLite database on `node:sqlite`, queried with `sql` templates. It holds
 * one connection: while a transaction runs, queries from outside it wait.
 *
 * ```ts
 * inject(Database).one<Recipe>(sql`select * from recipes where id = ${id}`);
 * ```
 */
export class SqliteDatabase implements AsyncDisposable {
  private readonly log: Logger;
  private readonly tracer = inject(Tracer);
  private readonly durations: Histogram;
  private readonly statements = new Map<string, StatementSync>();
  private readonly current: AsyncContext<Transaction>;
  private db: DatabaseSync | undefined;
  private gate: Promise<void> = Promise.resolve();
  private pinned: Transaction | undefined;

  constructor(
    /** The database's config section, such as `sqlite`. */
    readonly name: string,
    private readonly settings: SqliteSettings,
  ) {
    this.log = inject(Logger).child(name);
    this.current = new AsyncContext<Transaction>(`${name} transaction`);
    this.durations = inject(MetricsRegistry).histogram(
      'db_query_duration_seconds',
      'Database query duration in seconds, by operation.',
      { labels: ['database', 'operation', 'outcome'] },
    );
  }

  /** Runs a query and returns its rows and row count. */
  async query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    if (!isSqlQuery(query)) {
      throw new TypeError('Database queries must be sql`...` templates.');
    }
    const transaction = this.current.get() ?? this.pinned;
    if (transaction === undefined) {
      return this.exclusive(() => this.execute<Row>(query));
    }
    if (transaction.done) {
      throw ended();
    }
    return this.execute(query);
  }

  /** All rows. */
  async many<Row = Record<string, unknown>>(query: SqlQuery): Promise<Row[]> {
    return (await this.query<Row>(query)).rows;
  }

  /** The only row, or undefined when there is none. Throws when the query returns more than one row. */
  async one<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<Row | undefined> {
    return atMostOne((await this.query<Row>(query)).rows);
  }

  /** The first row, or undefined: for a query that may return several rows when one will do. */
  async first<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<Row | undefined> {
    return (await this.query<Row>(query)).rows[0];
  }

  /** The first column of the only row, or undefined. Throws when the query returns more than one row. */
  async value<T = unknown>(query: SqlQuery): Promise<T | undefined> {
    const row = await this.one(query);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the column type, as with query().
    return row === undefined ? undefined : (Object.values(row)[0] as T);
  }

  /**
   * Runs `fn` in a transaction, committed if it resolves and rolled back if
   * it throws. Every query inside uses it; nested calls create savepoints.
   */
  async transaction<R>(
    fn: () => Promise<R>,
    options: TransactionOptions = {},
  ): Promise<R> {
    const outer = this.current.get();
    if (outer !== undefined) {
      return this.savepoint(outer, fn);
    }
    const { pinned } = this;
    if (pinned !== undefined) {
      return this.exclusive(() => this.savepoint(pinned, fn));
    }
    const mode = options.mode ?? 'immediate';
    if (!MODES.has(mode)) {
      throw new TypeError(
        `transaction() needs a mode of deferred, immediate or exclusive, not ${mode}.`,
      );
    }

    const release = await this.acquire();
    const transaction: Transaction = {
      savepoints: { count: 0 },
      lock: Promise.resolve(),
      done: false,
    };
    try {
      return await this.current.run(transaction, async () => {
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
   * Opens a transaction that every query joins until `rollback()`, which
   * undoes them all: for tests that share a database. `transaction()` calls
   * inside become savepoints.
   *
   * ```ts
   * let test: TestTransaction;
   * beforeEach(async () => (test = await db.testTransaction()));
   * afterEach(() => test.rollback());
   * ```
   */
  async testTransaction(): Promise<TestTransaction> {
    if (this.pinned !== undefined || this.current.get() !== undefined) {
      throw new Error('A test transaction is already open.');
    }
    await this.exclusive(() => this.execute(sql`begin immediate`));
    const transaction: Transaction = {
      savepoints: { count: 0 },
      lock: Promise.resolve(),
      done: false,
    };
    this.pinned = transaction;
    const rollback = async (): Promise<void> => {
      if (transaction.done) {
        return;
      }
      await transaction.lock;
      transaction.done = true;
      this.pinned = undefined;
      await this.exclusive(() => {
        if (this.connection.isTransaction) {
          this.execute(sql`rollback`);
        }
      });
    };
    return { rollback, [Symbol.asyncDispose]: rollback };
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

  /**
   * Typed queries on a `table()` from `@tessellation/orm`.
   *
   * ```ts
   * await db.from(recipes).find({ where: { authorId }, with: { author: true } });
   * ```
   */
  from<T extends AnyTable>(table: T): Repository<T, SqlQuery> {
    return new Repository(table, sqliteQueries, this);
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

  private async savepoint<R>(
    outer: Transaction,
    fn: () => Promise<R>,
  ): Promise<R> {
    if (outer.done) {
      throw ended();
    }
    const previous = outer.lock;
    const turn: PromiseWithResolvers<void> = Promise.withResolvers();
    outer.lock = turn.promise;
    await previous;

    const inner: Transaction = {
      savepoints: outer.savepoints,
      lock: Promise.resolve(),
      done: false,
    };
    try {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- another savepoint may have ended the transaction while this one waited.
      if (outer.done) {
        throw ended();
      }
      const name = sql.identifier(`sp_${(outer.savepoints.count += 1)}`);
      return await this.current.run(inner, async () => {
        this.execute(sql`savepoint ${name}`);
        try {
          const result = await fn();
          this.execute(sql`release savepoint ${name}`);
          return result;
        } catch (error) {
          this.execute(sql`rollback to savepoint ${name}`);
          this.execute(sql`release savepoint ${name}`);
          throw error;
        }
      });
    } finally {
      inner.done = true;
      turn.resolve();
    }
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
    if (statement.columns().length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the row type, as with the driver itself.
      const rows = statement.all(...parameters) as Row[];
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
