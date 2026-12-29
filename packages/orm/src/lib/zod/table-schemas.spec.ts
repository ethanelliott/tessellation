import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import {
  array,
  bigint,
  boolean,
  createdAt,
  date,
  decimal,
  encrypted,
  id,
  type Insert,
  integer,
  json,
  mapped,
  oneOf,
  table,
  text,
  timestamp,
  type Update,
  uuid,
  vector,
} from '../../index.js';
import {
  insertSchema,
  paramsSchema,
  rowSchema,
  updateSchema,
} from '../../zod.js';

const orders = table('orders', {
  id: id(),
  key: uuid(),
  customer: text(),
  status: oneOf(['open', 'paid']).default('open'),
  total: decimal(10, 2),
  lines: integer(),
  units: bigint().nullable(),
  rush: boolean().default(false),
  due: date().nullable(),
  shipsAt: timestamp(),
  labels: array(text()).default([]),
  place: vector(2),
  options: json<{ gift: boolean }>(),
  taxNumber: encrypted(),
  weight: mapped(integer(), {
    toDatabase: (value: string) => Number(value),
    fromDatabase: String,
  }),
  doubled: integer().generatedAs('lines * 2'),
  createdAt: createdAt(),
});

describe('rowSchema', () => {
  const Order = rowSchema(orders, ['id', 'status', 'due', 'shipsAt']);

  it('has the columns named, with the types of a row', () => {
    const row = { id: 1, status: 'paid', due: null, shipsAt: new Date(0) };

    expect(Order.parse({ ...row, taxNumber: 'secret' })).toEqual(row);
    expectTypeOf<z.infer<typeof Order>>().toEqualTypeOf<{
      id: number;
      status: 'open' | 'paid';
      due: string | null;
      shipsAt: Date;
    }>();
  });

  it('can be extended like any zod object', () => {
    const WithCustomer = Order.pick({ id: true }).extend({
      customer: rowSchema(orders, ['customer']),
    });

    expect(
      WithCustomer.parse({ id: 1, customer: { customer: 'Ada' } }),
    ).toEqual({ id: 1, customer: { customer: 'Ada' } });
  });

  it('refuses a column the table does not have', () => {
    expect(() => rowSchema(orders, ['nope' as 'id'])).toThrow(
      'orders has no column nope.',
    );
  });
});

describe('insertSchema', () => {
  const NewOrder = insertSchema(orders, [
    'customer',
    'total',
    'shipsAt',
    'units',
    'status',
    'labels',
  ]);

  it('converts JSON to the values of an insert', () => {
    expect(
      NewOrder.parse({
        customer: 'Ada',
        total: '12.50',
        shipsAt: '2026-01-02T03:04:05+01:00',
        units: '9007199254740993',
      }),
    ).toEqual({
      customer: 'Ada',
      total: '12.50',
      shipsAt: new Date('2026-01-02T02:04:05Z'),
      units: 9_007_199_254_740_993n,
    });
    expectTypeOf<z.infer<typeof NewOrder>>().toExtend<
      Pick<
        Insert<typeof orders>,
        'customer' | 'labels' | 'shipsAt' | 'status' | 'total' | 'units'
      >
    >();
    expectTypeOf<z.input<typeof NewOrder>['shipsAt']>().toEqualTypeOf<string>();
  });

  it('refuses what the column cannot hold', () => {
    const problems = NewOrder.extend(
      insertSchema(orders, ['lines', 'place']).shape,
    ).safeParse({
      total: '1.234',
      shipsAt: 'tomorrow',
      status: 'lost',
      lines: 3_000_000_000,
      place: [1],
    });

    expect(problems.error?.issues.map(({ path }) => path[0])).toEqual([
      'customer',
      'total',
      'shipsAt',
      'status',
      'lines',
      'place',
    ]);
  });

  it('refuses columns whose values the table does not describe', () => {
    for (const column of ['options', 'taxNumber', 'weight'] as const) {
      expect(() => insertSchema(orders, [column])).toThrow(
        `The table does not say what orders.${column} holds, so it can't be checked.`,
      );
    }
    expect(() => insertSchema(orders, ['doubled' as 'lines'])).toThrow(
      'orders.doubled is computed by the database.',
    );
  });
});

describe('updateSchema', () => {
  it('requires nothing', () => {
    const Changes = updateSchema(orders, ['customer', 'due']);

    expect(Changes.parse({})).toEqual({});
    expect(Changes.parse({ due: null })).toEqual({ due: null });
    expectTypeOf<z.infer<typeof Changes>>().toExtend<Update<typeof orders>>();
  });
});

describe('paramsSchema', () => {
  it('reads columns from text', () => {
    const Params = paramsSchema(orders, ['id', 'rush', 'status', 'units']);

    expect(
      Params.parse({ id: '7', rush: 'true', status: 'paid', units: '5' }),
    ).toEqual({ id: 7, rush: true, status: 'paid', units: 5n });
    expect(Params.partial().parse({})).toEqual({});
    expectTypeOf<z.infer<typeof Params>['id']>().toEqualTypeOf<number>();
  });

  it('refuses keys that no row can have', () => {
    const Params = paramsSchema(orders, ['id']);

    for (const id of ['0', '1.5', 'abc', '99999999999']) {
      expect(Params.safeParse({ id }).success).toBe(false);
    }
  });
});

it('keeps a small integer within its range', () => {
  const people = table('people', { id: id(), age: integer({ size: 2 }) });
  const Person = insertSchema(people, ['age']);
  const Params = paramsSchema(people, ['age']);

  expect(Person.parse({ age: 32_767 })).toEqual({ age: 32_767 });
  expect(Params.parse({ age: '-32768' })).toEqual({ age: -32_768 });
  expect(Person.safeParse({ age: 32_768 }).error?.issues).toHaveLength(1);
  expect(Params.safeParse({ age: '-32769' }).error?.issues).toHaveLength(1);
});
