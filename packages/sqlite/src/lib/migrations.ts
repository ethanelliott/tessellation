import type { DatabaseSync } from 'node:sqlite';

import type { Logger } from '@tessellation/core';

import {
  type Migration,
  migrationContext,
  readMigrations,
  type Step,
} from './migration-files.js';

export type MigrationLog = Pick<Logger, 'info' | 'warn'>;

export interface MigrationStatus {
  name: string;
  /** `changed`: differs from what was applied. `missing`: applied but no longer in the directory. */
  state: 'applied' | 'pending' | 'changed' | 'missing';
  appliedAt?: Date;
}

interface AppliedMigration {
  readonly checksum: string;
  readonly appliedAt: Date;
}

type Rollbackable = Migration & { readonly down: Step };

export class Migrator {
  constructor(
    private readonly db: DatabaseSync,
    private readonly log: MigrationLog,
  ) {}

  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    this.ensureTable();
    this.verifyApplied(migrations, this.applied());

    const applied: string[] = [];
    for (const migration of migrations) {
      if (await this.apply(migration)) {
        applied.push(migration.name);
        this.log.info('Applied migration', {
          migration: migration.name,
          transactional: migration.transactional,
        });
      }
    }
    return applied;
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
    this.ensureTable();
    const done = this.applied();
    const latest = [...done.keys()].sort().reverse().slice(0, steps);
    const undone: string[] = [];
    for (const name of latest) {
      await this.undo(
        rollbackable(name, migrations.get(name), done.get(name)?.checksum),
      );
      undone.push(name);
      this.log.info('Rolled back migration', { migration: name });
    }
    return undone;
  }

  async status(directory: string): Promise<MigrationStatus[]> {
    const migrations = await readMigrations(directory);
    const exists = this.db
      .prepare(
        "select 1 from sqlite_schema where type = 'table' and name = 'tessellation_migrations'",
      )
      .get();
    const done =
      exists === undefined
        ? new Map<string, AppliedMigration>()
        : this.applied();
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
  }

  private ensureTable(): void {
    this.db.exec(
      "create table if not exists tessellation_migrations (name text primary key, checksum text not null, applied_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
    );
  }

  private async apply(migration: Migration): Promise<boolean> {
    try {
      return await this.run(migration.transactional, async () => {
        if (this.isApplied(migration.name)) {
          return false;
        }
        await migration.up(migrationContext(this.db));
        this.record(migration);
        return true;
      });
    } catch (error) {
      throw new Error(`Migration ${migration.name} failed.`, { cause: error });
    }
  }

  private async undo(migration: Rollbackable): Promise<void> {
    try {
      await this.run(migration.transactional, async () => {
        await migration.down(migrationContext(this.db));
        this.db
          .prepare('delete from tessellation_migrations where name = ?')
          .run(migration.name);
      });
    } catch (error) {
      throw new Error(`Rolling back migration ${migration.name} failed.`, {
        cause: error,
      });
    }
  }

  private async run<R>(
    transactional: boolean,
    work: () => Promise<R>,
  ): Promise<R> {
    if (!transactional) {
      return this.outsideTransaction(work);
    }
    this.db.exec('begin immediate');
    try {
      const result = await work();
      this.db.exec('commit');
      return result;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('rollback');
      }
      throw error;
    }
  }

  private async outsideTransaction<R>(work: () => Promise<R>): Promise<R> {
    const foreignKeys = this.db.prepare('pragma foreign_keys').get();
    try {
      return await work();
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('rollback');
      }
      throw error;
    } finally {
      this.db.exec(
        `pragma foreign_keys = ${foreignKeys?.['foreign_keys'] === 1 ? 'on' : 'off'}`,
      );
    }
  }

  private isApplied(name: string): boolean {
    return (
      this.db
        .prepare('select 1 from tessellation_migrations where name = ?')
        .get(name) !== undefined
    );
  }

  private record(migration: Migration): void {
    this.db
      .prepare(
        'insert into tessellation_migrations (name, checksum) values (?, ?)',
      )
      .run(migration.name, migration.checksum);
  }

  private applied(): Map<string, AppliedMigration> {
    const rows = this.db
      .prepare('select name, checksum, applied_at from tessellation_migrations')
      .all();
    return new Map(
      rows.map((row) => [
        String(row['name']),
        {
          checksum: String(row['checksum']),
          appliedAt: new Date(String(row['applied_at'])),
        },
      ]),
    );
  }

  private verifyApplied(
    migrations: readonly Migration[],
    done: ReadonlyMap<string, AppliedMigration>,
  ): void {
    const present = new Set(migrations.map((migration) => migration.name));
    for (const migration of migrations) {
      const applied = done.get(migration.name);
      if (applied !== undefined && applied.checksum !== migration.checksum) {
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

function rollbackable(
  name: string,
  migration: Migration | undefined,
  checksum: string | undefined,
): Rollbackable {
  if (migration === undefined) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it is not in the directory.`,
    );
  }
  if (checksum !== migration.checksum) {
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

function migrationState(
  migration: Migration,
  applied: AppliedMigration | undefined,
): MigrationStatus {
  if (applied === undefined) {
    return { name: migration.name, state: 'pending' };
  }
  return {
    name: migration.name,
    state: applied.checksum === migration.checksum ? 'applied' : 'changed',
    appliedAt: applied.appliedAt,
  };
}
