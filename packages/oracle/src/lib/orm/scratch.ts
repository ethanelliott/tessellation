import type { SqlQuery } from '@tessellation/orm';
import type {
  DatabaseSchema,
  Executor,
  MigrationLog,
} from '@tessellation/orm/dialect';
import oracledb from 'oracledb';

import { bindOf } from '../binds.js';
import { loginOf } from '../config.js';
import { prepareSession } from '../connections.js';
import { oracleMigrator } from '../migrations.js';
import { fetchTypeOf, resultOf } from '../results.js';
import { introspect } from './introspect.js';

export const quiet: MigrationLog = {
  info: () => undefined,
  warn: () => undefined,
};

type Connect = () => Promise<oracledb.Connection>;

export function connector(
  attributes: oracledb.ConnectionAttributes,
  schema?: string,
): Connect {
  return async () => {
    const connection = await oracledb.getConnection(attributes);
    await prepareSession(connection, schema);
    return connection;
  };
}

function connectionExecutor(
  connection: oracledb.Connection,
): Pick<Executor<SqlQuery>, 'query'> {
  return {
    query: async (query) =>
      resultOf(
        query,
        await connection.execute(query.text, query.values.map(bindOf), {
          fetchTypeHandler: fetchTypeOf,
        }),
      ),
  };
}

const OBJECTS = `select object_type, object_name from user_objects
  where object_type in ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'SEQUENCE', 'PROCEDURE', 'FUNCTION', 'PACKAGE', 'TYPE', 'SYNONYM')
    and generated = 'N' and secondary = 'N'
  order by decode(object_type, 'MATERIALIZED VIEW', 1, 'VIEW', 2, 'TABLE', 3, 4)`;

async function objectsIn(
  connection: oracledb.Connection,
): Promise<readonly (readonly [string, string])[]> {
  const { rows = [] } = await connection.execute<[string, string]>(OBJECTS);
  return rows;
}

async function empty(connection: oracledb.Connection): Promise<void> {
  const suffixes: Readonly<Record<string, string>> = {
    TABLE: ' cascade constraints purge',
    TYPE: ' force',
  };
  for (const [type, name] of await objectsIn(connection)) {
    await connection.execute(
      `drop ${type} if exists "${name}"${suffixes[type] ?? ''}`,
    );
  }
}

export async function schemaAt(url: string): Promise<DatabaseSchema> {
  const connection = await connector(loginOf(url))();
  try {
    return await introspect(connectionExecutor(connection));
  } finally {
    await connection.close();
  }
}

/** The tables the migrations make, built in the empty schema of the user at `url`. */
export async function migratedSchema(
  directory: string,
  url: string | undefined,
): Promise<DatabaseSchema> {
  if (url === undefined) {
    throw new Error(
      'Pass --url, or set ORACLE_SCRATCH_URL, with a user whose schema is empty, to build the migrations in: --url oracle://scratch:password@localhost:1521/FREEPDB1.',
    );
  }
  const connect = connector(loginOf(url));
  const connection = await connect();
  try {
    if ((await objectsIn(connection)).length > 0) {
      throw new Error(
        'The schema of the user in --url or ORACLE_SCRATCH_URL is not empty. Use one for this alone, since everything in it is dropped afterwards.',
      );
    }
    try {
      await oracleMigrator({
        connect,
        log: quiet,
        lockTimeout: 60_000,
      }).migrate(directory);
      return await introspect(connectionExecutor(connection));
    } finally {
      await empty(connection);
    }
  } finally {
    await connection.close();
  }
}
