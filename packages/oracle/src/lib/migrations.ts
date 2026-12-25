import type { MigrationContext } from '@tessellation/orm';
import {
  type AppliedMigration,
  type Migration,
  type MigrationLog,
  type MigrationStore,
  Migrator,
} from '@tessellation/orm/dialect';
import oracledb from 'oracledb';

import { LOCK_TIMED_OUT, LOCKED, NAME_TAKEN, oracleCode } from './errors.js';
import { migrationContext } from './migration-context.js';

export interface MigratorOptions {
  /** Opens a connection of the migrator's own. */
  readonly connect: () => Promise<oracledb.Connection>;
  readonly log: MigrationLog;
  readonly lockTimeout: number;
}

const TABLE = 'tessellation_migrations';
const LOCK = 'tessellation_migrations_lock';

export function oracleMigrator(options: MigratorOptions): Migrator {
  return new Migrator(new OracleMigrations(options), options.log);
}

async function createUnlessTaken(
  connection: oracledb.Connection,
  statement: string,
): Promise<void> {
  try {
    await connection.execute(statement);
  } catch (error) {
    if (oracleCode(error) !== NAME_TAKEN) {
      throw error;
    }
  }
}

interface AppliedRow {
  readonly NAME: string;
  readonly CHECKSUM: string;
  readonly APPLIED_AT: Date;
}

class OracleMigrations implements MigrationStore {
  private connection: oracledb.Connection | undefined;

  constructor(private readonly options: MigratorOptions) {}

  async locked<R>(work: () => Promise<R>): Promise<R> {
    return this.connected(async (lock) => {
      await createUnlessTaken(
        lock,
        `create table if not exists ${LOCK} (held number(1))`,
      );
      await this.lock(lock);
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
    const connection = await this.options.connect();
    try {
      return await use(connection);
    } finally {
      await connection.close();
    }
  }

  private async lock(connection: oracledb.Connection): Promise<void> {
    try {
      await connection.execute(`lock table ${LOCK} in exclusive mode nowait`);
      return;
    } catch (error) {
      if (oracleCode(error) !== LOCKED) {
        throw error;
      }
    }
    this.options.log.info('Waiting for another instance to finish migrating');
    const { lockTimeout } = this.options;
    try {
      await connection.execute(
        `lock table ${LOCK} in exclusive mode wait ${Math.max(1, Math.ceil(lockTimeout / 1000))}`,
      );
    } catch (error) {
      throw oracleCode(error) === LOCK_TIMED_OUT
        ? new Error(
            `Another instance held the migration lock, on the table ${LOCK}, for more than ${lockTimeout}ms.`,
            { cause: error },
          )
        : error;
    }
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
