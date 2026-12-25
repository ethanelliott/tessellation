import {
  createApplication,
  Encryption,
  provideConfigValues,
  provideEncryption,
} from '@tessellation/core';
import {
  anyOf,
  encrypted,
  gt,
  id,
  integer,
  like,
  mapped,
  max,
  ne,
  table,
  text,
} from '@tessellation/orm';
import {
  describe,
  expect,
  it,
  onTestFinished,
  inject as provided,
} from 'vitest';

import { Database, provideDatabase, sql } from '../../index.js';

const postgresUrl = provided('postgresUrl');

class Money {
  constructor(readonly cents: number) {}
}

interface Address {
  readonly city: string;
}

const upperCase = {
  toDatabase: (code: string) => code.toUpperCase(),
  fromDatabase: (code: string) => code.toLowerCase(),
};

const customers = table('mapped_customers', {
  id: id(),
  code: mapped(text(), upperCase),
  balance: mapped(integer(), {
    toDatabase: (money: Money) => money.cents,
    fromDatabase: (cents) => new Money(cents),
  }).default(new Money(500)),
  taxNumber: encrypted().nullable(),
  address: encrypted<Address>({ purpose: 'address' }).nullable(),
});

let encryption: () => Encryption;

async function start(): Promise<Database> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        encryption: { keys: ['key-'.repeat(8)] },
        postgres: { url: postgresUrl, max: 1 },
      }),
      provideEncryption(),
      provideDatabase(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  encryption = () => app.injector.get(Encryption);
  const db = app.injector.get(Database);
  await db.query(sql`create temporary table mapped_customers (
    id integer generated always as identity primary key,
    code text not null,
    balance integer not null default 500,
    tax_number text,
    address text
  )`);
  return db;
}

describe('mapped()', () => {
  it('reads and writes values as another type', async () => {
    const db = await start();
    const ada = await db.from(customers).insert({ code: 'ada' });
    await db.from(customers).insert({ code: 'bob', balance: new Money(20) });

    expect(ada).toMatchObject({ code: 'ada', balance: new Money(500) });
    expect(
      await db.value(
        sql`select code from mapped_customers where id = ${ada.id}`,
      ),
    ).toBe('ADA');
    expect(
      await db.from(customers).find({
        where: { balance: gt(new Money(100)) },
        select: ['code', 'balance'],
      }),
    ).toEqual([{ code: 'ada', balance: new Money(500) }]);
    expect(
      await db.from(customers).count({ code: anyOf(['ada', 'bob', 'eve']) }),
    ).toBe(2);
    expect(await db.from(customers).count({ code: like('AD%') })).toBe(1);

    await db.from(customers).update({ code: 'ada' }, { balance: new Money(1) });
    expect(
      await db.from(customers).aggregate({
        groupBy: ['code'],
        select: { most: max('balance') },
        orderBy: { code: 'asc' },
      }),
    ).toEqual([
      { code: 'ada', most: new Money(1) },
      { code: 'bob', most: new Money(20) },
    ]);
  });
});

describe('encrypted()', () => {
  it('stores what only the application can read', async () => {
    const db = await start();
    const values = { taxNumber: '123-45', address: { city: 'Paris' } };
    const ada = await db.from(customers).insert({ code: 'ada', ...values });
    await db.from(customers).insert({ code: 'bob' });

    expect(ada).toMatchObject(values);
    const row = await db.one<Record<string, string>>(
      sql`select * from mapped_customers where id = ${ada.id}`,
    );
    expect(JSON.stringify(row)).not.toMatch(/123-45|Paris/);
    expect(
      encryption().decrypt(
        row?.['tax_number'] ?? '',
        'mapped_customers.tax_number',
      ),
    ).toBe('"123-45"');
    expect(
      await db.from(customers).find({
        where: { taxNumber: null },
        select: ['code', 'address'],
      }),
    ).toEqual([{ code: 'bob', address: null }]);
    expect(await db.from(customers).count({ taxNumber: ne(null) })).toBe(1);
  });

  it('refuses queries that compare or sort it', async () => {
    const db = await start();
    await expect(
      db.from(customers).find({ where: { taxNumber: '123-45' } }),
    ).rejects.toThrow('taxNumber is encrypted');
    await expect(
      db.from(customers).find({ where: { taxNumber: anyOf(['1']) } }),
    ).rejects.toThrow('taxNumber is encrypted');
    await expect(
      db.from(customers).find({ orderBy: { taxNumber: 'asc' } }),
    ).rejects.toThrow('taxNumber is encrypted');
  });
});
