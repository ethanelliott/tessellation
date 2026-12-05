import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  AsyncContext,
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
import pg from 'pg';

import { PostgresConfig, type PostgresSettings } from './config.js';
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
}

interface Transaction {
  readonly client: pg.PoolClient;
  /** Shared by a transaction and its savepoints, so names never repeat. */
  readonly savepoints: { count: number };
  /** Settles when the last nested transaction started in this one ends. */
  lock: Promise<void>;
  /** Set once the transaction or savepoint has committed or rolled back. */
  done: boolean;
}

/** Thrown for queries in work that outlived its transaction. */
function ended(): Error {
  return new Error(
    'This query belongs to a transaction that has already ended. Await all work inside transaction() before it returns.',
  );
}

/** The transaction the current code runs in, if any. */
const CurrentTransaction = new AsyncContext<Transaction>('transaction');

const DATABASE_OPTIONS = new InjectionToken<PostgresSettings>(
  'DATABASE_OPTIONS',
  {
    factory: () => ({}),
  },
);

/**
 * A PostgreSQL connection pool. Queries take `sql` templates, so values are
 * always parameters. Inside `transaction()`, every query (from any service)
 * runs on the transaction's connection automatically.
 *
 * ```ts
 * class Projects {
 *   private readonly db = inject(Database);
 *
 *   find(id: string) {
 *     return this.db.one<Project>(sql`select * from projects where id = ${id}`);
 *   }
 * }
 * ```
 */
export class Database implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  readonly pool: pg.Pool;
  private readonly settings: PostgresSettings;
  private readonly log = inject(Logger).child('postgres');
  private readonly tracer = inject(Tracer);
  private readonly durations: Histogram | undefined;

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
    // An idle client can fail (e.g. the server restarted); log instead of crashing.
    this.pool.on('error', (error) =>
      this.log.error('Idle connection failed', { err: error }),
    );

    const metrics = inject(METRICS, { optional: true });
    if (metrics !== null) {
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
          if (transaction?.done) {
            throw ended();
          }
          const executor = transaction?.client ?? this.pool;
          const result = await executor.query({
            text,
            values: values as unknown[],
          });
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
    const row = await this.one<Record<string, unknown>>(query);
    return row === undefined ? undefined : (Object.values(row)[0] as T);
  }

  /**
   * Runs `fn` in a transaction: committed if it resolves, rolled back if it
   * throws. Every query inside, from any service, uses the transaction.
   * Nested calls create savepoints; nested calls started in parallel run one
   * after another, since they share one connection. Queries from work that
   * is still running after `fn` settles are refused rather than run outside
   * (or in a later use of) the connection.
   */
  async transaction<R>(
    fn: () => Promise<R>,
    options: TransactionOptions = {},
  ): Promise<R> {
    const outer = CurrentTransaction.get();
    if (outer !== undefined) {
      return this.savepoint(outer, fn);
    }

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
          options.readOnly ? 'read only' : '',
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
          } catch {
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
    // Savepoints on one connection nest; siblings must not interleave.
    const previous = outer.lock;
    const turn = Promise.withResolvers<void>();
    outer.lock = turn.promise;
    await previous;

    const inner: Transaction = {
      client: outer.client,
      savepoints: outer.savepoints,
      lock: Promise.resolve(),
      done: false,
    };
    try {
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

  /** @internal Connects on start, retrying with backoff. */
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

  /** Applies `.sql` files from `directory` that have not been applied yet. */
  async migrate(directory: string): Promise<string[]> {
    const files = (await readdir(directory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    const applied: string[] = [];

    // A dedicated connection holds an advisory lock, so replicas starting
    // together apply each migration once.
    const client = await this.pool.connect();
    try {
      await client.query(
        "select pg_advisory_lock(hashtext('tessellation_migrations'))",
      );
      await client.query(
        'create table if not exists tessellation_migrations (name text primary key, applied_at timestamptz not null default now())',
      );
      const done = new Set(
        (
          await client.query<{ name: string }>(
            'select name from tessellation_migrations',
          )
        ).rows.map((row) => row.name),
      );
      for (const file of files) {
        if (done.has(file)) {
          continue;
        }
        const text = await readFile(join(directory, file), 'utf8');
        await client.query('begin');
        try {
          await client.query(text);
          await client.query(
            'insert into tessellation_migrations (name) values ($1)',
            [file],
          );
          await client.query('commit');
        } catch (error) {
          await client.query('rollback');
          throw new Error(`Migration ${file} failed.`, { cause: error });
        }
        applied.push(file);
        this.log.info('Applied migration', { migration: file });
      }
    } finally {
      await client
        .query("select pg_advisory_unlock(hashtext('tessellation_migrations'))")
        .catch(() => undefined);
      client.release();
    }
    return applied;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.pool.end();
  }

  /** @internal */
  get migrationsDirectory(): string | undefined {
    return this.settings.migrations;
  }
}

/**
 * Connects to PostgreSQL for the lifetime of the application: checks the
 * connection and applies migrations on start, adds a `postgres` readiness
 * check, records metrics and spans when those are enabled, and closes the
 * pool on shutdown. List it before `provideHttp()`, so migrations finish
 * before requests arrive.
 */
export function provideDatabase(options: PostgresSettings = {}): Provider[] {
  return [
    provide(DATABASE_OPTIONS, { useValue: options }),
    provideConfig(PostgresConfig),
    Database,
    onStart(async () => {
      const database = inject(Database);
      const log = inject(Logger).child('postgres');
      await database.connect(log);
      if (database.migrationsDirectory !== undefined) {
        await database.migrate(database.migrationsDirectory);
      }
    }),
    // Cached briefly, so probes from several sources do not each query.
    readinessCheck('postgres', () => inject(Database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}
