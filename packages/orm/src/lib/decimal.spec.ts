import { describe, expect, it } from 'vitest';

import { decimalText, decimalUnits } from '../dialect.js';
import {
  array,
  contains,
  decimal,
  type Increments,
  json,
  type Table,
  table,
  text,
} from '../index.js';
import { compileWhere } from './where.js';

const price = decimal(5, 2).config;

describe('decimals', () => {
  it.each([
    ['12.5', 1250n, '12.50'],
    ['-0.05', -5n, '-0.05'],
    ['0', 0n, '0.00'],
    ['00012.3400', 1234n, '12.34'],
    ['999.99', 99_999n, '999.99'],
  ])('reads %s as whole units and back', (text, units, written) => {
    expect(decimalUnits(price, text)).toBe(units);
    expect(decimalText(price, units)).toBe(written);
  });

  it('writes no point without decimal places', () => {
    expect(decimalText(decimal(5).config, -42n)).toBe('-42');
  });

  it.each([
    ['1.005', 'more than 2 decimal places'],
    ['1000', 'does not fit a decimal of 5 digits'],
    ['1e3', "not '1e3'"],
    ['', "not ''"],
    [12.5, 'not number'],
  ])('refuses %s', (value, message) => {
    expect(() => decimalUnits(price, value)).toThrow(message);
  });

  it('reads a long run of zeros in no time', () => {
    const zeros = '0'.repeat(200_000);
    const started = performance.now();

    expect(decimalUnits(price, `12.5${zeros}`)).toBe(1250n);
    expect(() => decimalUnits(price, `1.${zeros}1`)).toThrow(
      'more than 2 decimal places',
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('refuses sizes and elements that cannot be', () => {
    expect(() => decimal(2, 3)).toThrow('not 2 and 3');
    expect(() => array(json<string>())).toThrow('cannot hold json values');
  });

  it('adds decimals as text', () => {
    type Accounts = Table<{ balance: ReturnType<typeof decimal> }>;
    const amounts: Increments<Accounts> = { balance: '-1.50' };
    expect(amounts.balance).toBe('-1.50');
    // @ts-expect-error a number could not hold every decimal.
    const rounded: Increments<Accounts> = { balance: 1.5 };
    expect(rounded.balance).toBe(1.5);
  });
});

describe('contains()', () => {
  it('is only for array columns', () => {
    const notes = table('notes', { body: text() });
    expect(() =>
      compileWhere(
        { body: contains(['x']) },
        {
          table: notes,
          withDeleted: false,
          dialect: {
            name: 'none',
            sql: Object.assign(() => ({ text: '', values: [] }), {
              identifier: () => ({ text: '', values: [] }),
              join: () => ({ text: '', values: [] }),
              unsafe: () => ({ text: '', values: [] }),
            }),
            now: '',
            noLimit: '',
            toDriver: (_, value) => value,
            fromDriver: (_, value) => value,
            compareLists: () => ({ text: '', values: [] }),
            jsonValue: () => ({ text: '', values: [] }),
            compareJsonLists: () => ({ text: '', values: [] }),
            distance: () => ({ text: '', values: [] }),
            search: () => ({
              matches: { text: '', values: [] },
              rank: { text: '', values: [] },
            }),
          },
        },
      ),
    ).toThrow('contains() is for array columns, not body.');
  });
});
