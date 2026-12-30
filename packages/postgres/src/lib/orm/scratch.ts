import { randomUUID } from 'node:crypto';

import type { SqlQuery } from '@tessellation/orm';
import type {
  DatabaseSchema,
  Executor,
  ExistingDatabase,
  MigrationLog,
} from '@tessellation/orm/dialect';
import pg from 'pg';

import { postgresMigrator } from '../migrations.js';
import { extensionsFor, startPglite } from '../pglite.js';
import { quote, quoteText } from './columns.js';
import { existingTables } from './existing-tables.js';
import {
  copyExtensionFunctions,
  explainHidden,
  extensionSchemas,
} from './extensions.js';
import { introspect } from './introspect.js';

export const quiet: MigrationLog = {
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

async function afterMigrations<T>(
  url: string,
  directory: string,
  read: (executor: Executor<SqlQuery>) => Promise<T>,
): Promise<T> {
  const schema = quote(
    `tessellation_scratch_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
  );
  return connected(url, async (pool) => {
    await pool.query(`create schema ${schema}`);
    await copyExtensionFunctions(pool, schema);
    await pool.query(
      `set search_path to ${[schema, ...(await extensionSchemas(pool))].join(', ')}`,
    );
    try {
      await postgresMigrator({ pool, log: quiet, lockTimeout: 60_000 }).migrate(
        directory,
      );
      return await read(poolExecutor(pool));
    } catch (error) {
      throw await explainHidden(pool, error);
    } finally {
      await pool.query(`drop schema ${schema} cascade`);
      await pool.query('reset search_path');
    }
  });
}

async function connected<T>(
  url: string,
  use: (pool: pg.Pool) => Promise<T>,
): Promise<T> {
  const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    idleTimeoutMillis: 0,
  });
  try {
    return await use(pool);
  } finally {
    await pool.end();
  }
}

export async function migratedSchemaAt(
  url: string,
  directory: string,
): Promise<DatabaseSchema> {
  return afterMigrations(url, directory, introspect);
}

/** The tables the migrations make, built at `url` or, without one, in an in-memory PGlite. */
export async function migratedSchema(
  directory: string,
  url: string | undefined,
): Promise<DatabaseSchema> {
  return url === undefined
    ? inPglite(directory, introspect)
    : migratedSchemaAt(url, directory);
}

async function inPglite<T>(
  directory: string,
  read: (executor: Executor<SqlQuery>) => Promise<T>,
): Promise<T> {
  await using database = await startPglite(
    'Pass --url to a scratch database, or install @electric-sql/pglite and @electric-sql/pglite-socket to use an in-memory one.',
    await extensionsFor(directory),
  );
  return await afterMigrations(database.url, directory, read);
}

async function onlyReading<T>(
  url: string,
  read: (executor: Executor<SqlQuery>) => Promise<T>,
): Promise<T> {
  return connected(url, async (pool) => {
    await pool.query('begin transaction read only');
    const found = await read(poolExecutor(pool));
    await pool.query('rollback');
    return found;
  });
}

export async function schemaAt(url: string): Promise<DatabaseSchema> {
  return onlyReading(url, introspect);
}

export const existingDatabase: ExistingDatabase = {
  probe: (table) =>
    `select to_regclass(${quoteText(quote(table))}) is not null as exists`,
  read: async (url, wanted) =>
    onlyReading(url, async (executor) => existingTables(executor, wanted)),
  rebuild: async (directory, wanted) =>
    inPglite(directory, async (executor) => existingTables(executor, wanted)),
};
