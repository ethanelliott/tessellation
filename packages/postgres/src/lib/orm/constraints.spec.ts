import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  check,
  constraintViolation,
  id,
  integer,
  relations,
  table,
  text,
  unique,
} from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { Database, provideDatabase, sql } from '../../index.js';
import { postgresSchema } from './schema-dialect.js';
import { migratedSchemaAt } from './scratch.js';

const owners = table('owners', { id: id(), email: text().unique() });

const { pets } = relations(
  {
    pets: table(
      'pets',
      { id: id(), name: text(), age: integer(), ownerId: integer() },
      {
        checks: (c) => [check('pets_age', `${c.age.sql} >= 0`)],
        indexes: (c) => [unique(c.ownerId, c.name)],
      },
    ),
    owners,
  },
  {
    pets: (r) => ({
      owner: r.one('owners', 'ownerId', { onDelete: 'restrict' }),
    }),
  },
);

const tables = [owners, pets];

const apps: Application[] = [];
const directories: string[] = [];
let pglite: PGlite;
let server: PGLiteSocketServer;
let url: string;

beforeAll(async () => {
  pglite = await PGlite.create();
  server = new PGLiteSocketServer({
    db: pglite,
    port: 0,
    host: '127.0.0.1',
    maxConnections: 4,
  });
  await server.start();
  url = `postgres://postgres@127.0.0.1:${server.getServerConn().split(':').at(-1) ?? ''}/postgres`;
});

afterAll(async () => {
  await server.stop();
  await pglite.close();
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  await pglite.exec('drop schema public cascade; create schema public;');
});

async function start(): Promise<Database> {
  const directory = mkdtempSync(join(tmpdir(), 'orm-constraints-'));
  directories.push(directory);
  await generateMigration({
    tables,
    current: await migratedSchemaAt(url, directory),
    dialect: postgresSchema,
    directory,
    name: 'create pets',
  });
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        postgres: { url, max: 1, migrations: directory, checkSchema: 'fail' },
      }),
      provideDatabase({ tables }),
    ],
  });
  apps.push(app);
  await app.start();
  return app.injector.get(Database);
}

async function violation(write: Promise<unknown>): Promise<unknown> {
  try {
    await write;
  } catch (error) {
    return constraintViolation(new Error('Could not save', { cause: error }));
  }
  return 'none';
}

describe('constraintViolation()', () => {
  it('tells which rule a write broke', async () => {
    const db = await start();
    const { id: ownerId } = await db.from(owners).insert({ email: 'a@b.co' });
    const rex = { name: 'Rex', age: 3, ownerId };
    await db.from(pets).insert(rex);

    expect(
      await violation(db.from(owners).insert({ email: 'a@b.co' })),
    ).toEqual({
      kind: 'unique',
      columns: ['email'],
      constraint: expect.stringContaining('email') as unknown,
    });
    expect(await violation(db.from(pets).insert(rex))).toMatchObject({
      kind: 'unique',
      columns: ['owner_id', 'name'],
    });
    expect(
      await violation(db.from(pets).insert({ ...rex, name: 'Bo', age: -1 })),
    ).toEqual({
      kind: 'check',
      columns: [],
      constraint: expect.stringContaining('pets_age') as unknown,
    });
    expect(
      await violation(db.query(sql`insert into owners (email) values (null)`)),
    ).toMatchObject({ kind: 'required', columns: ['email'] });
    expect(
      await violation(db.from(pets).insert({ ...rex, ownerId: 99 })),
    ).toMatchObject({ kind: 'reference', columns: ['owner_id'] });
    expect(
      await violation(db.from(owners).delete({ id: ownerId })),
    ).toMatchObject({ kind: 'reference' });
    expect(await violation(db.query(sql`select nothing`))).toBeUndefined();
    expect(constraintViolation('no error')).toBeUndefined();
  });
});
