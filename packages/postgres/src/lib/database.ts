import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
      // Another savepoint may have ended the transaction while this one waited.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above.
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
   * Applies pending `.sql` files from `directory` in name order, each in a
   * transaction unless it starts with `-- tessellation: no-transaction`.
   */
  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    const applied: string[] = [];

    const client = await this.pool.connect();
    let locked = false;
    try {
      await this.lockMigrations(client);
      locked = true;
      await ensureMigrationsTable(client);
      const done = await appliedMigrations(client);
      await this.verifyApplied(client, migrations, done);

      for (const migration of migrations) {
        if (done.has(migration.name)) {
          continue;
        }
        const record = (): Promise<unknown> =>
          client.query(
            'insert into tessellation_migrations (name, checksum) values ($1, $2)',
            [migration.name, migration.checksum],
          );
        try {
          if (migration.transactional) {
            await client.query('begin');
            try {
              await client.query(migration.text);
              await record();
              await client.query('commit');
            } catch (error) {
              await client.query('rollback');
              throw error;
            }
          } else {
            await client.query(migration.text);
            await record();
          }
        } catch (error) {
          throw new Error(`Migration ${migration.name} failed.`, {
            cause: error,
          });
        }
        applied.push(migration.name);
        this.log.info('Applied migration', {
          migration: migration.name,
          transactional: migration.transactional,
        });
      }
    } finally {
      if (locked) {
        await client
          .query(`select pg_advisory_unlock(${MIGRATION_LOCK})`)
          .catch((error: unknown) => {
            this.log.warn('Could not release the migration lock', {
              err: error,
            });
          });
      }
      client.release();
    }
    return applied;
  }

  /** The state of each migration in `directory`, without applying any. */
  async migrationStatus(directory: string): Promise<MigrationStatus[]> {
    const migrations = await readMigrations(directory);
    const client = await this.pool.connect();
    try {
      const exists = await client.query<{ exists: boolean }>(
        "select to_regclass('tessellation_migrations') is not null as exists",
      );
      const done = exists.rows[0]?.exists
        ? await appliedMigrations(client)
        : new Map<string, AppliedMigration>();
      const names = new Set(migrations.map((migration) => migration.name));
      const status: MigrationStatus[] = migrations.map((migration) => {
        const applied = done.get(migration.name);
        if (applied === undefined) {
          return { name: migration.name, state: 'pending' };
        }
        return {
          name: migration.name,
          state:
            applied.checksum !== null && applied.checksum !== migration.checksum
              ? 'changed'
              : 'applied',
          appliedAt: applied.appliedAt,
        };
      });
      for (const [name, applied] of done) {
        if (!names.has(name)) {
          status.push({ name, state: 'missing', appliedAt: applied.appliedAt });
        }
      }
      return status.sort((a, b) => a.name.localeCompare(b.name));
    } finally {
      client.release();
    }
  }

  private async lockMigrations(client: pg.PoolClient): Promise<void> {
    const timeout = this.settings.migrationLockTimeout ?? 300_000;
    const deadline = Date.now() + timeout;
    let logged = false;
    for (;;) {
      const result = await client.query<{ locked: boolean }>(
        `select pg_try_advisory_lock(${MIGRATION_LOCK}) as locked`,
      );
      if (result.rows[0]?.locked) {
        return;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Another instance held the migration lock for more than ${timeout}ms. If none is migrating, a stale session may hold it: see pg_locks for locktype 'advisory'.`,
        );
      }
      if (!logged) {
        this.log.info('Waiting for another instance to finish migrating');
        logged = true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async verifyApplied(
    client: pg.PoolClient,
    migrations: readonly Migration[],
    done: ReadonlyMap<string, AppliedMigration>,
  ): Promise<void> {
    const present = new Set(migrations.map((migration) => migration.name));
    for (const migration of migrations) {
      const applied = done.get(migration.name);
      if (applied === undefined) {
        continue;
      }
      if (applied.checksum === null) {
        await client.query(
          'update tessellation_migrations set checksum = $2 where name = $1',
          [migration.name, migration.checksum],
        );
      } else if (applied.checksum !== migration.checksum) {
        throw new Error(
          `Migration ${migration.name} was changed after it was applied. Revert the change and add a new migration instead. (If the change is harmless, such as a comment, update its checksum in tessellation_migrations to ${migration.checksum}.)`,
        );
      }
    }
    for (const name of done.keys()) {
      if (!present.has(name)) {
        this.log.warn('An applied migration is missing from the directory', {
          migration: name,
        });
      }
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.pool.end();
  }

  get migrationsDirectory(): string | undefined {
    return this.settings.migrations;
  }
}

const MIGRATION_LOCK = "hashtext('tessellation_migrations')";
const NO_TRANSACTION = /^\s*--\s*tessellation:\s*no-transaction\s*$/m;

interface Migration {
  readonly name: string;
  readonly text: string;
  readonly checksum: string;
  readonly transactional: boolean;
}

interface AppliedMigration {
  readonly checksum: string | null;
  readonly appliedAt: Date;
}

export interface MigrationStatus {
  name: string;
  /** `changed`: differs from what was applied. `missing`: applied but no longer in the directory. */
  state: 'applied' | 'pending' | 'changed' | 'missing';
  appliedAt?: Date;
}

async function readMigrations(directory: string): Promise<Migration[]> {
  const files = (await readdir(directory))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  return Promise.all(
    files.map(async (name) => {
      const text = await readFile(join(directory, name), 'utf8');
      const normalized = text.replaceAll('\r\n', '\n');
      return {
        name,
        text,
        checksum: createHash('sha256').update(normalized).digest('hex'),
        transactional: !NO_TRANSACTION.test(leadingComments(normalized)),
      };
    }),
  );
}

function leadingComments(text: string): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '' && !trimmed.startsWith('--')) {
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

async function ensureMigrationsTable(client: pg.PoolClient): Promise<void> {
  await client.query(
    'create table if not exists tessellation_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  await client.query(
    'alter table tessellation_migrations add column if not exists checksum text',
  );
}

async function appliedMigrations(
  client: pg.PoolClient,
): Promise<Map<string, AppliedMigration>> {
  const result = await client.query<{
    name: string;
    checksum: string | null;
    applied_at: Date;
  }>('select name, checksum, applied_at from tessellation_migrations');
  return new Map(
    result.rows.map((row) => [
      row.name,
      { checksum: row.checksum, appliedAt: row.applied_at },
    ]),
  );
}

/**
 * Connects to PostgreSQL for the lifetime of the application, applying
 * migrations on start and adding a `postgres` readiness check.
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
    readinessCheck('postgres', () => inject(Database).ping(), {
      timeout: 2000,
      cache: 1000,
    }),
  ];
}
