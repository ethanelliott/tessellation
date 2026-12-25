import type { MigrationContext } from '@tessellation/orm';
import {
  type AppliedMigration,
  type Migration,
  type MigrationStore,
  Migrator,
} from '@tessellation/orm/dialect';
import oracledb from 'oracledb';

import { migrationContext } from './migration-context.js';
import {
  createUnlessTaken,
  lockSchema,
  type SchemaWork,
  withConnection,
} from './schema-lock.js';

const TABLE = 'tessellation_migrations';

export function oracleMigrator(options: SchemaWork): Migrator {
  return new Migrator(new OracleMigrations(options), options.log);
}

interface AppliedRow {
  readonly NAME: string;
  readonly CHECKSUM: string;
  readonly APPLIED_AT: Date;
}

class OracleMigrations implements MigrationStore {
  private connection: oracledb.Connection | undefined;

  constructor(private readonly options: SchemaWork) {}

  async locked<R>(work: () => Promise<R>): Promise<R> {
    return this.connected(async (lock) => {
      await lockSchema(lock, this.options);
      return this.connected(async (connection) => {
        await createUnlessTaken(
          connection,
          `create table if not exists ${TABLE} (name varchar2(255) primary key, checksum varchar2(64) not null, applied_at timestamp(3) with local time zone default systimestamp not null)`,
        );
        this.connection = connection;
        try {
          return await work();
        } finally {
          this.connection = undefined;
        }
      });
    });
  }

  async applied(): Promise<Map<string, AppliedMigration>> {
    return this.connection === undefined
      ? this.connected(readApplied)
      : readApplied(this.connection);
  }

  async run<R>(
    _transactional: boolean,
    work: (db: MigrationContext) => Promise<R>,
  ): Promise<R> {
    const connection = this.migrating();
    try {
      const result = await work(migrationContext(connection));
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  }

  async record({ name, checksum }: Migration): Promise<void> {
    await this.migrating().execute(
      `insert into ${TABLE} (name, checksum) values (:1, :2)`,
      [name, checksum],
    );
  }

  async forget(name: string): Promise<void> {
    await this.migrating().execute(`delete from ${TABLE} where name = :1`, [
      name,
    ]);
  }

  private migrating(): oracledb.Connection {
    if (this.connection === undefined) {
      throw new Error('Migrations run only while holding the migration lock.');
    }
    return this.connection;
  }

  private async connected<R>(
    use: (connection: oracledb.Connection) => Promise<R>,
  ): Promise<R> {
    return withConnection(this.options.connect, use);
  }
}

async function readApplied(
  connection: oracledb.Connection,
): Promise<Map<string, AppliedMigration>> {
  const tables = await connection.execute(
    `select 1 from all_tables where owner = sys_context('userenv', 'current_schema') and table_name = upper(:1)`,
    [TABLE],
  );
  if (tables.rows?.length === 0) {
    return new Map();
  }
  const { rows = [] } = await connection.execute<AppliedRow>(
    `select name, checksum, applied_at from ${TABLE}`,
    [],
    { outFormat: oracledb.OUT_FORMAT_OBJECT },
  );
  return new Map(
    rows.map((row) => [
      row.NAME,
      { checksum: row.CHECKSUM, appliedAt: row.APPLIED_AT },
    ]),
  );
}
