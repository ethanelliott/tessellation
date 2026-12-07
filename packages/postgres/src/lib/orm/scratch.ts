import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import type { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { SqlQuery } from '@tessellation/orm';
import type {
  DatabaseSchema,
  Executor,
  MigrationLog,
} from '@tessellation/orm/dialect';
import pg from 'pg';

import { postgresMigrator } from '../migrations.js';
import { introspect } from './introspect.js';
import { quote } from './schema-dialect.js';

const quiet: MigrationLog = {
  info: () => undefined,
  warn: () => undefined,
};

function poolExecutor(pool: pg.Pool): Executor<SqlQuery> {
  return {
    query: async (query) => {
      const result = await pool.query<Record<string, unknown>>({
        text: query.text,
        values: [...query.values],
      });
      return { rows: result.rows, rowCount: result.rowCount ?? 0 };
    },
  };
}

/** Applies the migrations in a temporary schema at `url` and reads back the tables they make. */
export async function migratedSchemaAt(
  url: string,
  directory: string,
): Promise<DatabaseSchema> {
  const schema = quote(
    `tessellation_scratch_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
  );
  const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    idleTimeoutMillis: 0,
  });
  try {
    await pool.query(`create schema ${schema}`);
    await pool.query(`set search_path to ${schema}`);
    try {
      await postgresMigrator({ pool, log: quiet, lockTimeout: 60_000 }).migrate(
        directory,
      );
      return await introspect(poolExecutor(pool));
    } finally {
      await pool.query(`drop schema ${schema} cascade`);
      await pool.query('reset search_path');
    }
  } finally {
    await pool.end();
  }
}

interface PgliteModules {
  readonly PGlite: typeof PGlite;
  readonly PGLiteSocketServer: typeof PGLiteSocketServer;
}

async function pgliteModules(): Promise<PgliteModules> {
  try {
    const [core, socket] = await Promise.all([
      import('@electric-sql/pglite'),
      import('@electric-sql/pglite-socket'),
    ]);
    return {
      PGlite: core.PGlite,
      PGLiteSocketServer: socket.PGLiteSocketServer,
    };
  } catch (error) {
    throw new Error(
      'Pass --url to a scratch database, or install @electric-sql/pglite and @electric-sql/pglite-socket to use an in-memory one.',
      { cause: error },
    );
  }
}

/** The tables the migrations make, built at `url` or, without one, in an in-memory PGlite. */
export async function migratedSchema(
  directory: string,
  url: string | undefined,
): Promise<DatabaseSchema> {
  if (url !== undefined) {
    return migratedSchemaAt(url, directory);
  }
  const { PGlite, PGLiteSocketServer } = await pgliteModules();
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({
    db,
    port: 0,
    host: '127.0.0.1',
    maxConnections: 4,
  });
  await server.start();
  try {
    const port = server.getServerConn().split(':').at(-1) ?? '';
    return await migratedSchemaAt(
      `postgres://postgres@127.0.0.1:${port}/postgres`,
      directory,
    );
  } finally {
    await server.stop();
    await db.close();
  }
}

/** Undoes the last `steps` migrations applied to the database at `url`. */
export async function rollbackAt(
  directory: string,
  url: string,
  steps: number,
): Promise<string[]> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    return await postgresMigrator({
      pool,
      log: quiet,
      lockTimeout: 60_000,
    }).rollback(directory, steps);
  } finally {
    await pool.end();
  }
}
