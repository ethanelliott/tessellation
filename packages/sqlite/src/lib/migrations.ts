import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import type { Logger } from '@tessellation/core';

export type MigrationLog = Pick<Logger, 'info' | 'warn'>;

export interface MigrationStatus {
  name: string;
  /** `changed`: differs from what was applied. `missing`: applied but no longer in the directory. */
  state: 'applied' | 'pending' | 'changed' | 'missing';
  appliedAt?: Date;
}

interface Migration {
  readonly name: string;
  readonly text: string;
  readonly checksum: string;
  readonly transactional: boolean;
}

interface AppliedMigration {
  readonly checksum: string;
  readonly appliedAt: Date;
}

const NO_TRANSACTION = /^\s*--\s*tessellation:\s*no-transaction\s*$/m;

export class Migrator {
  constructor(
    private readonly db: DatabaseSync,
    private readonly log: MigrationLog,
  ) {}

  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    this.db.exec(
      "create table if not exists tessellation_migrations (name text primary key, checksum text not null, applied_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
    );
    this.verifyApplied(migrations, this.applied());

    const applied: string[] = [];
    for (const migration of migrations) {
      if (this.apply(migration)) {
        applied.push(migration.name);
        this.log.info('Applied migration', {
          migration: migration.name,
          transactional: migration.transactional,
        });
      }
    }
    return applied;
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

  private apply(migration: Migration): boolean {
    try {
      if (!migration.transactional) {
        return this.applyOutsideTransaction(migration);
      }
      this.db.exec('begin immediate');
      try {
        if (this.isApplied(migration.name)) {
          this.db.exec('commit');
          return false;
        }
        this.db.exec(migration.text);
        this.record(migration);
        this.db.exec('commit');
        return true;
      } catch (error) {
        if (this.db.isTransaction) {
          this.db.exec('rollback');
        }
        throw error;
      }
    } catch (error) {
      throw new Error(`Migration ${migration.name} failed.`, { cause: error });
    }
  }

  private applyOutsideTransaction(migration: Migration): boolean {
    if (this.isApplied(migration.name)) {
      return false;
    }
    const foreignKeys = this.db.prepare('pragma foreign_keys').get();
    try {
      this.db.exec(migration.text);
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
    this.record(migration);
    return true;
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
