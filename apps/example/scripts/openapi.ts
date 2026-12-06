/**
 * Writes the example's OpenAPI document, as served at /docs/openapi.json, to
 * a file (default dist/openapi.json), so tools can check it without a
 * running server:
 *
 *   node scripts/openapi.ts [file]
 *
 * The app reads its real configuration (config/application.yaml) with no
 * HTTP transport, the health server on a free local port, jobs off, and an
 * in-memory PostgreSQL (PGlite) instead of a database server.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createApplication, provideConfigOptions } from '@tessellation/core';
import { HttpServer } from '@tessellation/http';

import { appProviders } from '../src/app.ts';

const output = resolve(process.argv[2] ?? 'dist/openapi.json');

const pglite = await PGlite.create();
const database = new PGLiteSocketServer({
  db: pglite,
  port: 0,
  host: '127.0.0.1',
});
await database.start();
const databasePort = Number(database.getServerConn().split(':').at(-1));

const app = createApplication({
  providers: [
    ...appProviders(),
    provideConfigOptions({
      directory: join(import.meta.dirname, '../config'),
      profiles: [],
      values: {
        http: { transport: 'none' },
        health: { port: 0, host: '127.0.0.1' },
        jobs: { enabled: false },
        postgres: {
          url: `postgres://postgres@127.0.0.1:${databasePort}/postgres`,
          max: 1,
          migrations: join(import.meta.dirname, '../migrations'),
        },
        logging: { level: 'warn', levels: { projects: 'warn' } },
      },
    }),
  ],
});

await app.start();
try {
  const response = await app.injector
    .get(HttpServer)
    .request({ method: 'GET', path: '/docs/openapi.json' });
  if (response.status !== 200) {
    throw new Error(
      `GET /docs/openapi.json returned ${response.status}: ${response.text()}`,
    );
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(response.json(), null, 2)}\n`);
  console.log(`Wrote ${output}`);
} finally {
  await app.stop();
  await database.stop();
  await pglite.close();
}
