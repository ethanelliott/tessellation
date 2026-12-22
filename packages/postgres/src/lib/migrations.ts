import type { MigrationContext } from '@tessellation/orm';
import {
  type AppliedMigration,
  type Migration,
  type MigrationLog,
  type MigrationStore,
  Migrator,
} from '@tessellation/orm/dialect';
import type pg from 'pg';

import { migrationContext } from './migration-files.js';

export interface MigratorOptions {
  readonly pool: pg.Pool;
  readonly log: MigrationLog;
  readonly lockTimeout: number;
}

const MIGRATION_LOCK = "hashtext('tessellation_migrations')";

export function postgresMigrator(options: MigratorOptions): Migrator {
  return new Migrator(new PostgresMigrations(options), options.log);
}

class PostgresMigrations implements MigrationStore {
  private client: pg.PoolClient | undefined;

  constructor(private readonly options: MigratorOptions) {}

  async locked<R>(work: () => Promise<R>): Promise<R> {
    const client = await this.options.pool.connect();
    let locked = false;
    try {
      await this.lock(client);
      locked = true;
      await client.query('set statement_timeout = 0');
      await client.query(
        'create table if not exists tessellation_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())',
      );
      this.client = client;
      return await work();
    } finally {
      this.client = undefined;
      if (locked) {
        await this.unlock(client);
      }
      client.release();
    }
  }

  async applied(): Promise<Map<string, AppliedMigration>> {
    const queries = this.client ?? this.options.pool;
    const exists = await queries.query<{ exists: boolean }>(
      "select to_regclass('tessellation_migrations') is not null as exists",
    );
    if (!exists.rows[0]?.exists) {
      return new Map();
    }
    const result = await queries.query<{
      name: string;
      checksum: string;
      applied_at: Date;
    }>('select name, checksum, applied_at from tessellation_migrations');
    return new Map(
      result.rows.map((row) => [
        row.name,
        { checksum: row.checksum, appliedAt: row.applied_at },
      ]),
    );
  }

  async run<R>(
    transactional: boolean,
    work: (db: MigrationContext) => Promise<R>,
  ): Promise<R> {
    const client = this.connection();
    if (!transactional) {
      return work(migrationContext(client));
    }
    await client.query('begin');
    try {
      const result = await work(migrationContext(client));
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }

  async record(migration: Migration): Promise<void> {
    await this.connection().query(
      'insert into tessellation_migrations (name, checksum) values ($1, $2)',
      [migration.name, migration.checksum],
    );
  }

  async forget(name: string): Promise<void> {
    await this.connection().query(
      'delete from tessellation_migrations where name = $1',
      [name],
    );
  }

  private connection(): pg.PoolClient {
    if (this.client === undefined) {
      throw new Error('Migrations run only while holding the migration lock.');
    }
    return this.client;
  }

  private async lock(client: pg.PoolClient): Promise<void> {
    const timeout = this.options.lockTimeout;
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
        this.options.log.info(
          'Waiting for another instance to finish migrating',
        );
        logged = true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async unlock(client: pg.PoolClient): Promise<void> {
    await client
      .query(
        `reset statement_timeout; select pg_advisory_unlock(${MIGRATION_LOCK})`,
      )
      .catch((error: unknown) => {
        this.options.log.warn('Could not release the migration lock', {
          err: error,
        });
      });
  }
}
