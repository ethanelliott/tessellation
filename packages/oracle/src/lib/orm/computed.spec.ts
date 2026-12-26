import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  type AnyTable,
  check,
  id,
  index,
  type Insert,
  integer,
  oneOf,
  table,
  text,
  type Update,
} from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  expectTypeOf,
  it,
} from 'vitest';

import { TestSchemas } from '../../../test-schemas.js';
import { Database, provideDatabase, sql } from '../../index.js';
import { oracleSchema } from './schema-dialect.js';
import { migratedSchema } from './scratch.js';

const apps: Application[] = [];
const directories: string[] = [];
const schemas = new TestSchemas();
let scratchUrl: string;

beforeAll(async () => {
  scratchUrl = await schemas.create();
});

afterAll(() => schemas.drop());

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function generate(
  tables: readonly AnyTable[],
  directory: string,
  name: string,
): Promise<string> {
  const generated = await generateMigration({
    tables,
    current: await migratedSchema(directory, scratchUrl),
    dialect: oracleSchema,
    directory,
    name,
  });
  return generated?.source ?? '';
}

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'computed-'));
  directories.push(directory);
  return directory;
}

async function start(
  tables: readonly AnyTable[],
  migrations: string,
): Promise<Database> {
  const app = createApplication({
    providers: [
      provideConfigValues({ oracle: { url: await schemas.create() } }),
      provideDatabase({ tables, migrations, checkSchema: 'fail' }),
    ],
  });
  apps.push(app);
  await app.start();
  return app.injector.get(Database);
}

const plain = {
  id: id(),
  price: integer(),
  quantity: integer().default(1),
  note: text().nullable(),
};
const lines = table('lines', {
  ...plain,
  total: integer().generatedAs('price * quantity'),
});

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the table's type follows from its columns.
const indexedLines = (expression: string) =>
  table(
    'lines',
    { ...plain, total: integer().generatedAs(expression) },
    {
      indexes: (c) => [index(c.total)],
      checks: (c) => [check('sane', `${c.total.sql} >= 0`)],
    },
  );

describe('generated columns', () => {
  it('computes a column, and refuses to write it', async () => {
    expectTypeOf<Insert<typeof lines>>().toEqualTypeOf<{
      id?: number;
      price: number;
      quantity?: number;
      note?: string | null;
    }>();
    expectTypeOf<keyof Update<typeof lines>>().toEqualTypeOf<
      'id' | 'note' | 'price' | 'quantity'
    >();
    const migrations = scratch();
    await generate([lines], migrations, 'create lines');
    expect(await generate([lines], migrations, 'nothing')).toBe('');
    const db = await start([lines], migrations);
    const line = await db.from(lines).insert({ price: 5, quantity: 3 });
    expect(line.total).toBe(15);
    expect(
      await db.from(lines).update({ id: line.id }, { quantity: 4 }),
    ).toMatchObject([{ total: 20 }]);
    expect(await db.from(lines).find({ where: { total: 20 } })).toHaveLength(1);
    await expect(
      // @ts-expect-error a generated column cannot be written
      db.from(lines).update({ id: line.id }, { total: 1 }),
    ).rejects.toThrow('The database computes lines.total');
    expect(() => integer().default(1).generatedAs('1')).toThrow(
      'from the expression alone',
    );
  });

  it('adds, changes and drops the expression with migrations', async () => {
    const migrations = scratch();
    const base = table('lines', plain);
    await generate([base], migrations, 'create lines');
    await generate([lines], migrations, 'add total');
    const doubled = indexedLines('price * quantity * 2');
    expect(await generate([doubled], migrations, 'double total')).toContain(
      'written by hand on it have to be added again',
    );
    const tripled = indexedLines('price * quantity * 3');
    await generate([tripled], migrations, 'triple total');
    expect(await generate([tripled], migrations, 'nothing')).toBe('');
    const db = await start([tripled], migrations);
    await db.from(tripled).insert({ price: 5, quantity: 3 });
    expect(await db.from(tripled).find()).toMatchObject([{ total: 45 }]);
    await expect(db.from(tripled).insert({ price: -1 })).rejects.toThrow(
      /constraint/i,
    );

    await db.rollback();
    expect(await db.from(doubled).find()).toMatchObject([{ total: 30 }]);
    await db.rollback();
    expect(await db.from(lines).find()).toMatchObject([{ total: 15 }]);
    await db.rollback();
    expect(await db.schemaChanges([base])).toEqual([]);
    expect(await db.from(base).find()).toHaveLength(1);
  });

  it('turns a generated column into a plain one and back', async () => {
    const migrations = scratch();
    const stored = table('lines', { ...plain, total: integer().nullable() });
    const computed = table('lines', {
      ...plain,
      total: integer().generatedAs('price * quantity').nullable(),
    });
    await generate([computed], migrations, 'create lines');
    await generate([stored], migrations, 'store total');
    const again = await generate([computed], migrations, 'compute total');
    expect(again).toContain('dropped with its data, and computed from now on');
    const db = await start([computed], migrations);
    await db.query(sql`insert into lines (price, quantity) values (2, 3)`);
    await db.rollback();
    await db.from(stored).insert({ price: 1, total: 9 });
    expect(
      await db.from(stored).find({ select: ['total'], orderBy: { id: 'asc' } }),
    ).toEqual([{ total: 6 }, { total: 9 }]);
  });
});

describe('checked values', () => {
  it('holds a column to its values, and follows the list', async () => {
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the table's type follows from its columns.
    const jobs = (...more: string[]) =>
      table('jobs', {
        id: id(),
        state: oneOf(['new', "it's done", ...more], { check: true }),
      });
    const migrations = scratch();
    await generate([jobs()], migrations, 'create jobs');
    await generate([jobs('failed')], migrations, 'allow failed');
    const db = await start([jobs('failed')], migrations);
    await db
      .from(jobs())
      .insertMany([{ state: 'failed' }, { state: "it's done" }]);
    await expect(db.from(jobs()).insert({ state: 'other' })).rejects.toThrow(
      /check constraint/i,
    );
  });
});
