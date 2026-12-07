import {
  AsyncContext,
  type Counter,
  type Histogram,
  inject,
  InjectionToken,
  Logger,
  METRICS,
  onStart,
  provide,
  provideConfig,
  type ProvidedIn,
  type Provider,
  readinessCheck,
  Tracer,
} from '@tessellation/core';
import {
  type AnyTable,
  Repository,
  type SchemaChange,
  schemaChanges,
} from '@tessellation/orm';
import pg from 'pg';

import { PostgresConfig, type PostgresSettings } from './config.js';
import { type MigrationStatus, Migrator } from './migrations.js';
import { checkSchema } from './orm/check.js';
import { introspect } from './orm/introspect.js';
import { postgresQueries } from './orm/query-dialect.js';
import { postgresSchema } from './orm/schema-dialect.js';
import { isSqlQuery, sql, type SqlQuery } from './sql.js';

export interface QueryResult<Row> {
  readonly rows: Row[];
  /** Rows inserted, updated, deleted or returned. */
  readonly rowCount: number;
}

export type IsolationLevel =
  'read committed' | 'repeatable read' | 'serializable';

export interface TransactionOptions {
  isolation?: IsolationLevel;
  readOnly?: boolean;
  /**
   * Times to rerun the transaction after a serialization failure or deadlock.
   * Defaults to `postgres.transactionRetries`.
   */
  retries?: number;
}

const RETRYABLE = new Set(['40001', '40P01']);

function sqlState(error: unknown): string | undefined {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

interface Transaction {
  readonly client: pg.PoolClient;
  readonly savepoints: { count: number };
  lock: Promise<void>;
  done: boolean;
}

function ended(): Error {
  return new Error(
    'This query belongs to a transaction that has already ended. Await all work inside transaction() before it returns.',
  );
}

const CurrentTransaction = new AsyncContext<Transaction>('transaction');

const DATABASE_OPTIONS = new InjectionToken<PostgresSettings>(
  'DATABASE_OPTIONS',
  {
    factory: () => ({}),
  },
);

/**
 * A PostgreSQL connection pool, queried with `sql` templates.
 *
 * ```ts
 * inject(Database).one<Project>(sql`select * from projects where id = ${id}`);
 * ```
 */
export class Database implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  readonly pool: pg.Pool;
  private readonly settings: PostgresSettings;
  private readonly log = inject(Logger).child('postgres');
  private readonly tracer = inject(Tracer);
  private readonly durations: Histogram | undefined;
  private readonly retriesCounter: Counter | undefined;

  constructor() {
    this.settings = {
      ...inject(DATABASE_OPTIONS),
      ...inject(PostgresConfig, { optional: true }),
    };
    const s = this.settings;
    this.pool = new pg.Pool({
      ...(s.url === undefined ? {} : { connectionString: s.url }),
      ...(s.host === undefined ? {} : { host: s.host }),
      ...(s.port === undefined ? {} : { port: s.port }),
      ...(s.database === undefined ? {} : { database: s.database }),
      ...(s.user === undefined ? {} : { user: s.user }),
      ...(s.password === undefined ? {} : { password: s.password }),
      ...(s.ssl === true ? { ssl: true } : {}),
      ...(s.statementTimeout === undefined
        ? {}
        : { statement_timeout: s.statementTimeout }),
      max: s.max ?? 10,
      idleTimeoutMillis: s.idleTimeout ?? 30_000,
      connectionTimeoutMillis: s.connectionTimeout ?? 5000,
    });
    this.pool.on('error', (error) =>
      this.log.error('Idle connection failed', { err: error }),
    );

    const metrics = inject(METRICS, { optional: true });
    if (metrics !== null) {
      this.retriesCounter = metrics.counter(
        'db_transaction_retries_total',
        'Transactions run again after a serialization failure or deadlock.',
        { labels: ['reason'] },
      );
      this.durations = metrics.histogram(
        'db_query_duration_seconds',
        'Database query duration in seconds, by operation.',
        { labels: ['operation', 'outcome'] },
      );
      metrics.gauge('db_pool_connections', 'Pool connections by state.', {
        labels: ['state'],
        collect: (gauge) => {
          gauge.set(this.pool.totalCount - this.pool.idleCount, {
            state: 'busy',
          });
          gauge.set(this.pool.idleCount, { state: 'idle' });
          gauge.set(this.pool.waitingCount, { state: 'waiting' });
        },
      });
    }
  }

  /** Runs a query and returns its rows and row count. */
  async query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<QueryResult<Row>> {
    if (!isSqlQuery(query)) {
      throw new TypeError('Database queries must be sql`...` templates.');
    }
    const { text, values } = query;
    const operation = /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'UNKNOWN';
    const started = performance.now();

    return this.tracer.span(
      `db ${operation}`,
      async (span) => {
        span.setAttribute('db.system', 'postgresql');
        span.setAttribute('db.operation.name', operation);
        span.setAttribute('db.query.text', text);
        let outcome = 'success';
        try {
          const transaction = CurrentTransaction.get();
          if (transaction?.done === true) {
            throw ended();
          }
          const executor = transaction?.client ?? this.pool;
          const result = await executor.query({
            text,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- pg reads the values without changing them.
            values: values as unknown[],
          });
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the row type, as with pg itself.
          return { rows: result.rows as Row[], rowCount: result.rowCount ?? 0 };
        } catch (error) {
          outcome = 'error';
          throw error;
        } finally {
          const elapsed = performance.now() - started;
          this.durations?.observe(elapsed / 1000, { operation, outcome });
          if (elapsed >= (this.settings.slowQuery ?? 1000)) {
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

  /**
   * Typed queries on a `table()` from `@tessellation/orm`.
   *
   * ```ts
   * await db.from(recipes).find({ where: { authorId }, with: { author: true } });
   * ```
   */
  from<T extends AnyTable>(table: T): Repository<T, SqlQuery> {
    return new Repository(table, postgresQueries, this);
  }

  /** How the current schema differs from the tables' definitions; empty when it matches. */
  async schemaChanges(tables: readonly AnyTable[]): Promise<SchemaChange[]> {
    return schemaChanges(tables, await introspect(this), postgresSchema);
  }

  /** All rows. */
  async many<Row = Record<string, unknown>>(query: SqlQuery): Promise<Row[]> {
    return (await this.query<Row>(query)).rows;
  }

  /** The first row, or undefined. */
  async one<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<Row | undefined> {
    return (await this.query<Row>(query)).rows[0];
  }

  /** The first column of the first row, or undefined. */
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
    const outer = CurrentTransaction.get();
    if (outer !== undefined) {
      return this.savepoint(outer, fn);
    }

    const retries = options.retries ?? this.settings.transactionRetries ?? 0;
    if (!Number.isInteger(retries) || retries < 0) {
      throw new TypeError(
        `transaction() needs retries to be a whole number of 0 or more, not ${retries}.`,
      );
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.attempt(fn, options);
      } catch (error) {
        const state = sqlState(error);
        if (
          attempt >= retries ||
          state === undefined ||
          !RETRYABLE.has(state)
        ) {
          throw error;
        }
        const delay = Math.min(10 * 2 ** attempt, 1000) * (0.5 + Math.random());
        this.log.warn('Retrying transaction', {
          sqlState: state,
          attempt: attempt + 1,
          retries,
          delayMs: Math.round(delay),
        });
        this.retriesCounter?.inc({
          reason: state === '40001' ? 'serialization' : 'deadlock',
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  private async attempt<R>(
    fn: () => Promise<R>,
    options: TransactionOptions,
  ): Promise<R> {
    const client = await this.pool.connect();
    const transaction: Transaction = {
      client,
      savepoints: { count: 0 },
      lock: Promise.resolve(),
      done: false,
    };
    let broken = false;
    try {
      return await CurrentTransaction.run(transaction, async () => {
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
          await this.query(sql`commit`);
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
      client.release(broken);
    }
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
      client: outer.client,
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
      return await CurrentTransaction.run(inner, async () => {
        await this.query(sql`savepoint ${name}`);
        try {
          const result = await fn();
          await this.query(sql`release savepoint ${name}`);
          return result;
        } catch (error) {
          await this.query(sql`rollback to savepoint ${name}`);
          throw error;
        }
      });
    } finally {
      inner.done = true;
      turn.resolve();
    }
  }

  async connect(log: Logger): Promise<void> {
    const attempts = this.settings.connectAttempts ?? 5;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.ping();
        log.info('Connected', { attempt });
        return;
      } catch (error) {
        if (attempt >= attempts) {
          throw new Error('Could not connect to PostgreSQL.', { cause: error });
        }
        const delay = Math.min(200 * 2 ** (attempt - 1), 3000);
        log.warn('Could not connect; retrying', {
          attempt,
          delayMs: delay,
          err: error,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  /** Whether the database answers a trivial query. */
  async ping(): Promise<boolean> {
    await this.pool.query('select 1');
    return true;
  }

  /**
   * Applies pending migrations from `directory` in name order, each in a
   * transaction unless it opts out: `.sql` files starting with
   * `-- tessellation: no-transaction`, or modules exporting
   * `transaction = false`. Modules export `up(db)` and may export `down(db)`.
   */
  async migrate(directory: string): Promise<string[]> {
    return this.migrator().migrate(directory);
  }

  /**
   * Undoes the last `steps` applied migrations, newest first, with their
   * `down` steps. Refuses one without a `down`, or changed since it was applied.
   */
  async rollback(directory: string, steps = 1): Promise<string[]> {
    return this.migrator().rollback(directory, steps);
  }

  /** The state of each migration in `directory`, without applying any. */
  async migrationStatus(directory: string): Promise<MigrationStatus[]> {
    return this.migrator().status(directory);
  }

  private migrator(): Migrator {
    return new Migrator({
      pool: this.pool,
      log: this.log,
      lockTimeout: this.settings.migrationLockTimeout ?? 300_000,
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.pool.end();
  }

  get migrationsDirectory(): string | undefined {
    return this.settings.migrations;
  }

  get schemaCheck(): 'off' | 'warn' | 'fail' {
    return this.settings.checkSchema ?? 'warn';
  }
}

export interface DatabaseOptions extends PostgresSettings {
  /** Table definitions to compare with the database on start, per `checkSchema`. */
  tables?: readonly AnyTable[];
}

/**
 * Connects to PostgreSQL for the lifetime of the application, applying
 * migrations on start, comparing the result with `tables`, and adding a
 * `postgres` readiness check.
 */
export function provideDatabase(options: DatabaseOptions = {}): Provider[] {
  const { tables = [], ...settings } = options;
  return [
    provide(DATABASE_OPTIONS, { useValue: settings }),
    provideConfig(PostgresConfig),
    Database,
    onStart(async () => {
      const database = inject(Database);
      const log = inject(Logger).child('postgres');
      await database.connect(log);
      if (database.migrationsDirectory !== undefined) {
        await database.migrate(database.migrationsDirectory);
      }
      await checkSchema(database, tables, {
        mode: database.schemaCheck,
        log,
        program: 'tessellation-postgres',
      });
    }),
    readinessCheck('postgres', () => inject(Database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}
