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
  gt,
  id,
  integer,
  relations,
  type Row,
  table,
  text,
  unique,
  view,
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
import { Database, provideDatabase } from '../../index.js';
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
  const directory = mkdtempSync(join(tmpdir(), 'views-'));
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

const customers = table('customers', { id: id(), name: text() });
const orderTable = table('orders', {
  id: id(),
  customerId: integer(),
  price: integer(),
});
const { orders } = relations(
  { orders: orderTable, customers },
  {
    orders: (r) => ({
      customer: r.one('customers', 'customerId'),
    }),
  },
);

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the view's type follows from its columns.
const totalsOver = (least: number) =>
  relations(
    {
      totals: view(
        'totals',
        {
          customerId: integer().primaryKey(),
          orders: integer(),
          total: integer(),
        },
        {
          as: `select customer_id, cast(count(*) as integer) as orders, cast(sum(price) as integer) as total
        from orders where price >= ${least} group by customer_id`,
        },
      ),
      customers,
    },
    { totals: (r) => ({ customer: r.one('customers', 'customerId') }) },
  ).totals;
const totals = totalsOver(0);
const best = view(
  'best',
  { customerId: integer() },
  { as: 'select customer_id from totals where total > 10' },
);

async function addOrders(db: Database): Promise<void> {
  await db.from(customers).insertMany([{ name: 'Ada' }, { name: 'Bo' }]);
  await db.from(orders).insertMany([
    { customerId: 1, price: 5 },
    { customerId: 1, price: 10 },
    { customerId: 2, price: 1 },
  ]);
}

describe('views', () => {
  it('reads a view like a table, and refuses to write it', async () => {
    expectTypeOf<Row<typeof totals>>().toEqualTypeOf<{
      customerId: number;
      orders: number;
      total: number;
    }>();
    const all = [customers, orders, totals, best];
    const migrations = scratch();
    await generate(all, migrations, 'create all');
    expect(await generate(all, migrations, 'nothing')).toBe('');
    const db = await start(all, migrations);
    await addOrders(db);
    expect(
      await db.from(totals).find({
        where: { total: gt(1) },
        with: { customer: true },
      }),
    ).toEqual([
      {
        customerId: 1,
        orders: 2,
        total: 15,
        customer: { id: 1, name: 'Ada' },
      },
    ]);
    expect(await db.from(totals).page({ limit: 1 })).toMatchObject({
      items: [{ customerId: 1 }],
      next: expect.any(String),
    });
    expect(await db.from(best).find()).toEqual([{ customerId: 1 }]);
    await expect(db.from(totals).insert({ orders: 1 })).rejects.toThrow(
      'totals is a view, so it cannot be written.',
    );
    await expect(db.from(totals).delete({ customerId: 1 })).rejects.toThrow(
      'is a view',
    );
    await expect(db.from(totals).refresh()).rejects.toThrow(
      'not a materialized view',
    );
  });

  it('changes a view, those that read it, and the tables below it', async () => {
    const migrations = scratch();
    await generate([customers, orders, totals, best], migrations, 'create all');
    const changed = totalsOver(5);
    const all = [customers, orders, changed, best];
    const up = await generate(all, migrations, 'leave out small orders');
    expect(up.match(/drop view/g)).toHaveLength(4);
    const { retyped } = relations(
      {
        retyped: table('orders', {
          id: id(),
          customerId: integer(),
          price: integer().nullable(),
        }),
        customers,
      },
      { retyped: (r) => ({ customer: r.one('customers', 'customerId') }) },
    );
    const later = [customers, retyped, changed];
    await generate(later, migrations, 'change price');
    expect(await generate(later, migrations, 'nothing')).toBe('');
    const db = await start([...later, best], migrations);
    await addOrders(db);
    expect(await db.from(changed).count()).toBe(1);
    await db.rollback();
    expect(await db.schemaChanges(all)).toEqual([]);
    expect(await db.schemaChanges([totals])).toMatchObject([
      { kind: 'dropView', view: { name: 'totals' } },
      { kind: 'createView', view: { name: 'totals' } },
    ]);
    await db.rollback();
    expect(await db.schemaChanges([customers, orders, totals, best])).toEqual(
      [],
    );
    expect(await db.from(totals).count()).toBe(2);
  });

  it('keeps the rows of a materialized view until it is refreshed', async () => {
    const kept = view(
      'kept',
      { customerId: integer(), total: integer() },
      {
        as: 'select customer_id, cast(sum(price) as number(10)) as total from orders group by customer_id',
        materialized: true,
        indexes: (c) => [unique(c.customerId)],
      },
    );
    const all = [customers, orders, kept];
    const migrations = scratch();
    await generate(all, migrations, 'create all');
    expect(await generate(all, migrations, 'nothing')).toBe('');
    const db = await start(all, migrations);
    await addOrders(db);
    expect(await db.from(kept).count()).toBe(0);
    await db.from(kept).refresh();
    expect(await db.from(kept).count()).toBe(2);
    await db.from(orders).delete({ customerId: 2 });
    await db.from(kept).refresh({ concurrently: true });
    expect(await db.from(kept).find()).toEqual([{ customerId: 1, total: 15 }]);
    await db.rollback();
    expect(await db.schemaChanges([kept])).toHaveLength(1);
  });
});
