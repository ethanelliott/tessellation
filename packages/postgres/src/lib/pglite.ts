import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Extensions, PGlite } from '@electric-sql/pglite';
import type { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { migrationFiles } from '@tessellation/orm/dialect';

const MAX_CONNECTIONS = 10;

export interface PgliteServer extends AsyncDisposable {
  readonly url: string;
  readonly exec: (sql: string) => Promise<unknown>;
}

export async function startPglite(
  whenMissing: string,
  extensions: object = {},
): Promise<PgliteServer> {
  const { PGlite, PGLiteSocketServer } = await pgliteModules(whenMissing);
  const db = await PGlite.create({
    extensions: { ...(await pgliteExtensions()), ...extensions },
  });
  const server = new PGLiteSocketServer({
    db,
    port: 0,
    host: '127.0.0.1',
    maxConnections: MAX_CONNECTIONS,
  });
  await server.start();
  const port = server.getServerConn().split(':').at(-1) ?? '';
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    exec: async (sql) => db.exec(sql),
    [Symbol.asyncDispose]: async () => {
      await server.stop();
      await db.close();
    },
  };
}

const HAS_ITS_OWN_PACKAGE = 'vector';
const CREATED_EXTENSION =
  /create\s+extension\s+(?:if\s+not\s+exists\s+)?"?([a-z][\w-]*)/gi;

export async function extensionsFor(directory: string): Promise<object> {
  const texts = await Promise.all(
    (await migrationFiles(directory)).map(async (file) =>
      readFile(join(directory, file), 'utf8'),
    ),
  );
  const names = new Set(
    texts
      .flatMap((text) => [...text.matchAll(CREATED_EXTENSION)])
      .map(([, name]) => name.toLowerCase().replaceAll('-', '_')),
  );
  names.delete(HAS_ITS_OWN_PACKAGE);
  const found = await Promise.all([...names].map(contributed));
  return Object.fromEntries<unknown>(found.flat());
}

async function contributed(name: string): Promise<[string, unknown][]> {
  const specifier = `@electric-sql/pglite/contrib/${name}`;
  try {
    const loaded: unknown = await import(specifier);
    return typeof loaded === 'object' && loaded !== null
      ? Object.entries(loaded)
      : [];
  } catch (error) {
    if (isMissingModule(error)) {
      return [];
    }
    throw error;
  }
}

async function pgliteExtensions(): Promise<Extensions> {
  try {
    const { vector } = await import('@electric-sql/pglite-pgvector');
    return { vector };
  } catch (error) {
    if (isMissingModule(error)) {
      return {};
    }
    throw error;
  }
}

function isMissingModule(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND'
  );
}

interface PgliteModules {
  readonly PGlite: typeof PGlite;
  readonly PGLiteSocketServer: typeof PGLiteSocketServer;
}

async function pgliteModules(whenMissing: string): Promise<PgliteModules> {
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
    throw isMissingModule(error)
      ? new Error(whenMissing, { cause: error })
      : error;
  }
}
