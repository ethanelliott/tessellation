import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Logger } from '@tessellation/core';
import type pg from 'pg';

export interface MigratorOptions {
  readonly pool: pg.Pool;
  readonly log: Logger;
  /** Milliseconds to wait for another instance to finish migrating. */
  readonly lockTimeout: number;
}

/** Applies `.sql` migrations, one instance at a time, and reports their state. */
export class Migrator {
  private readonly pool: pg.Pool;
  private readonly log: Logger;
  private readonly lockTimeout: number;

  constructor(options: MigratorOptions) {
    this.pool = options.pool;
    this.log = options.log;
    this.lockTimeout = options.lockTimeout;
  }

  /** Applies pending migrations from `directory`. Returns the names applied. */
  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    const applied: string[] = [];

    const client = await this.pool.connect();
    let locked = false;
    try {
      await this.lock(client);
      locked = true;
      await ensureMigrationsTable(client);
      const done = await appliedMigrations(client);
      await this.verifyApplied(client, migrations, done);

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
    } finally {
      if (locked) {
        await this.unlock(client);
      }
      client.release();
    }
    return applied;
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

/** Runs one migration and records it, in a transaction unless it opts out. */
async function apply(
  client: pg.PoolClient,
  migration: Migration,
): Promise<void> {
  try {
    if (!migration.transactional) {
      await client.query(migration.text);
      await record(client, migration);
      return;
    }
    await client.query('begin');
    try {
      await client.query(migration.text);
      await record(client, migration);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  } catch (error) {
    throw new Error(`Migration ${migration.name} failed.`, { cause: error });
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
