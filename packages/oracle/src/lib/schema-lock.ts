import type { MigrationLog } from '@tessellation/orm/dialect';
import type oracledb from 'oracledb';

import { LOCK_TIMED_OUT, LOCKED, NAME_TAKEN, oracleCode } from './errors.js';

export interface SchemaWork {
  readonly connect: () => Promise<oracledb.Connection>;
  readonly log: MigrationLog;
  readonly lockTimeout: number;
}

const LOCK = 'tessellation_migrations_lock';

export async function createUnlessTaken(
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

export async function lockSchema(
  connection: oracledb.Connection,
  { log, lockTimeout }: Omit<SchemaWork, 'connect'>,
): Promise<void> {
  await createUnlessTaken(
    connection,
    `create table if not exists ${LOCK} (held number(1))`,
  );
  try {
    await connection.execute(`lock table ${LOCK} in exclusive mode nowait`);
    return;
  } catch (error) {
    if (oracleCode(error) !== LOCKED) {
      throw error;
    }
  }
  log.info('Waiting for another instance to finish migrating');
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

export async function withConnection<R>(
  connect: SchemaWork['connect'],
  use: (connection: oracledb.Connection) => Promise<R>,
): Promise<R> {
  const connection = await connect();
  try {
    return await use(connection);
  } finally {
    await connection.close();
  }
}

export async function createTables(
  work: SchemaWork,
  statements: readonly string[],
): Promise<void> {
  await withConnection(work.connect, async (lock) => {
    await lockSchema(lock, work);
    await withConnection(work.connect, async (connection) => {
      for (const statement of statements) {
        await createUnlessTaken(connection, statement);
      }
    });
  });
}
