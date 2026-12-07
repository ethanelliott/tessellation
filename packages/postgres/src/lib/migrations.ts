import type { Logger } from '@tessellation/core';
import type pg from 'pg';

import {
  type Migration,
  migrationContext,
  readMigrations,
  type Step,
} from './migration-files.js';

export type MigrationLog = Pick<Logger, 'info' | 'warn'>;

export interface MigratorOptions {
  readonly pool: pg.Pool;
  readonly log: MigrationLog;
  readonly lockTimeout: number;
}

export class Migrator {
  private readonly pool: pg.Pool;
  private readonly log: MigrationLog;
  private readonly lockTimeout: number;

  constructor(options: MigratorOptions) {
    this.pool = options.pool;
    this.log = options.log;
    this.lockTimeout = options.lockTimeout;
  }

  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    return this.locked(async (client) => {
      const done = await appliedMigrations(client);
      await this.verifyApplied(client, migrations, done);
      const applied: string[] = [];
      for (const migration of migrations) {
        if (!done.has(migration.name)) {
          await apply(client, migration);
          applied.push(migration.name);
          this.log.info('Applied migration', {
            migration: migration.name,
            transactional: migration.transactional,
          });
        }
      }
      return applied;
    });
  }

  async rollback(directory: string, steps: number): Promise<string[]> {
    if (!Number.isInteger(steps) || steps < 1) {
      throw new TypeError(
        `rollback() needs steps to be a whole number of 1 or more, not ${steps}.`,
      );
    }
    const migrations = new Map(
      (await readMigrations(directory)).map((migration) => [
        migration.name,
        migration,
      ]),
    );
    return this.locked(async (client) => {
      const done = await appliedMigrations(client);
      const latest = [...done.keys()].sort().reverse().slice(0, steps);
      const undone: string[] = [];
      for (const name of latest) {
        const migration = migrations.get(name);
        await undo(
          client,
          rollbackable(name, migration, done.get(name)?.checksum),
        );
        undone.push(name);
        this.log.info('Rolled back migration', { migration: name });
      }
      return undone;
    });
  }

  private async locked<R>(
    work: (client: pg.PoolClient) => Promise<R>,
  ): Promise<R> {
    const client = await this.pool.connect();
    let locked = false;
    try {
      await this.lock(client);
      locked = true;
      await ensureMigrationsTable(client);
      return await work(client);
    } finally {
      if (locked) {
        await this.unlock(client);
      }
      client.release();
    }
  }

  /** The state of each migration in `directory`, without applying any. */
  async status(directory: string): Promise<MigrationStatus[]> {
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
      const status = migrations.map((migration) =>
        migrationState(migration, done.get(migration.name)),
      );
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

  private async lock(client: pg.PoolClient): Promise<void> {
    const timeout = this.lockTimeout;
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

  private async unlock(client: pg.PoolClient): Promise<void> {
    await client
      .query(`select pg_advisory_unlock(${MIGRATION_LOCK})`)
      .catch((error: unknown) => {
        this.log.warn('Could not release the migration lock', { err: error });
      });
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
}

async function inTransaction(
  client: pg.PoolClient,
  transactional: boolean,
  work: () => Promise<void>,
): Promise<void> {
  if (!transactional) {
    await work();
    return;
  }
  await client.query('begin');
  try {
    await work();
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

async function apply(
  client: pg.PoolClient,
  migration: Migration,
): Promise<void> {
  try {
    await inTransaction(client, migration.transactional, async () => {
      await migration.up(migrationContext(client));
      await record(client, migration);
    });
  } catch (error) {
    throw new Error(`Migration ${migration.name} failed.`, { cause: error });
  }
}

function rollbackable(
  name: string,
  migration: Migration | undefined,
  checksum: string | null | undefined,
): Migration & { readonly down: Step } {
  if (migration === undefined) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it is not in the directory.`,
    );
  }
  if (checksum !== null && checksum !== migration.checksum) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it was changed after it was applied.`,
    );
  }
  if (migration.down === undefined) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it has no down step.`,
    );
  }
  return { ...migration, down: migration.down };
}

async function undo(
  client: pg.PoolClient,
  migration: Migration & { readonly down: Step },
): Promise<void> {
  try {
    await inTransaction(client, migration.transactional, async () => {
      await migration.down(migrationContext(client));
      await client.query(
        'delete from tessellation_migrations where name = $1',
        [migration.name],
      );
    });
  } catch (error) {
    throw new Error(`Rolling back migration ${migration.name} failed.`, {
      cause: error,
    });
  }
}

async function record(
  client: pg.PoolClient,
  migration: Migration,
): Promise<void> {
  await client.query(
    'insert into tessellation_migrations (name, checksum) values ($1, $2)',
    [migration.name, migration.checksum],
  );
}

function migrationState(
  migration: Migration,
  applied: AppliedMigration | undefined,
): MigrationStatus {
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
}

const MIGRATION_LOCK = "hashtext('tessellation_migrations')";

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
