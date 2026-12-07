import type { DatabaseSync } from 'node:sqlite';

import type { MigrationContext } from '@tessellation/orm';
import {
  type AppliedMigration,
  type Migration,
  type MigrationLog,
  type MigrationStore,
  Migrator,
} from '@tessellation/orm/dialect';

import { migrationContext } from './migration-files.js';

export function sqliteMigrator(db: DatabaseSync, log: MigrationLog): Migrator {
  return new Migrator(new SqliteMigrations(db), log);
}

class SqliteMigrations implements MigrationStore {
  constructor(private readonly db: DatabaseSync) {}

  locked<R>(work: () => Promise<R>): Promise<R> {
    this.db.exec(
      "create table if not exists tessellation_migrations (name text primary key, checksum text not null, applied_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
    );
    return work();
  }

  applied(): Promise<Map<string, AppliedMigration>> {
    const exists = this.db
      .prepare(
        "select 1 from sqlite_schema where type = 'table' and name = 'tessellation_migrations'",
      )
      .get();
    if (exists === undefined) {
      return Promise.resolve(new Map<string, AppliedMigration>());
    }
    const rows = this.db
      .prepare('select name, checksum, applied_at from tessellation_migrations')
      .all();
    return Promise.resolve(
      new Map(
        rows.map((row) => [
          String(row['name']),
          {
            checksum: String(row['checksum']),
            appliedAt: new Date(String(row['applied_at'])),
          },
        ]),
      ),
    );
  }

  async run<R>(
    transactional: boolean,
    work: (db: MigrationContext) => Promise<R>,
  ): Promise<R> {
    const context = migrationContext(this.db);
    if (!transactional) {
      return this.outsideTransaction(() => work(context));
    }
    this.db.exec('begin immediate');
    try {
      const result = await work(context);
      this.db.exec('commit');
      return result;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('rollback');
      }
      throw error;
    }
  }

  record(migration: Migration): Promise<void> {
    this.db
      .prepare(
        'insert into tessellation_migrations (name, checksum) values (?, ?)',
      )
      .run(migration.name, migration.checksum);
    return Promise.resolve();
  }

  forget(name: string): Promise<void> {
    this.db
      .prepare('delete from tessellation_migrations where name = ?')
      .run(name);
    return Promise.resolve();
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
}
