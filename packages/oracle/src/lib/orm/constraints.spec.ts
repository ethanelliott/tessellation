import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

import { TestSchemas } from '../../../test-schemas.js';
import { Database, provideDatabase, sql } from '../../index.js';
import { oracleSchema } from './schema-dialect.js';
import { migratedSchema } from './scratch.js';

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
const schemas = new TestSchemas();
let scratchUrl: string;

beforeAll(async () => {
  scratchUrl = await schemas.create();
});

afterAll(() => schemas.drop());

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function start(): Promise<Database> {
  const directory = mkdtempSync(join(tmpdir(), 'orm-constraints-'));
  directories.push(directory);
  await generateMigration({
    tables,
    current: await migratedSchema(directory, scratchUrl),
    dialect: oracleSchema,
    directory,
    name: 'create pets',
  });
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        oracle: {
          url: await schemas.create(),
          migrations: directory,
          checkSchema: 'fail',
        },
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
      constraint: 'owners_email_key',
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
    ).toMatchObject({ kind: 'reference', columns: [] });
    expect(
      await violation(db.from(owners).delete({ id: ownerId })),
    ).toMatchObject({ kind: 'reference' });
    expect(await violation(db.query(sql`select nothing`))).toBeUndefined();
    expect(constraintViolation('no error')).toBeUndefined();
  });
});
