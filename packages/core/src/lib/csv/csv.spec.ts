import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import {
  CsvError,
  type CsvSource,
  readCsv,
  type ReadCsvOptions,
  writeCsv,
  type WriteCsvOptions,
} from '../../index.js';

function read(
  source: CsvSource,
  options?: ReadCsvOptions<undefined>,
): Promise<Record<string, string>[]> {
  return collect(readCsv(source, options));
}

async function write<T extends object>(
  rows: Iterable<T>,
  options?: WriteCsvOptions<T>,
): Promise<string> {
  return (await collect(writeCsv(rows, options))).join('');
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) {
    items.push(item);
  }
  return items;
}

async function* inChunks(
  bytes: Uint8Array,
  size: number,
): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

const TRICKY = [
  { a: 'plain', b: 'with, comma', c: '' },
  { a: 'with "quotes"', b: 'two\r\nlines\n', c: ' spaced ' },
  { a: '"', b: '""', c: ',' },
  { a: 'Žluťoučký 🐴', b: '5" pipe', c: 'end' },
];

describe('readCsv', () => {
  it('reads rows by the names in the first one', async () => {
    const text = '\uFEFFid, name \r\n1,Ada\r\n\r\n2,"Bo ""B"" Li"\n3,5" pipe';
    expect(await read(text)).toEqual([
      { id: '1', name: 'Ada' },
      { id: '2', name: 'Bo "B" Li' },
      { id: '3', name: '5" pipe' },
    ]);
    expect(await read('')).toEqual([]);
    expect(
      await read('1;x\n', { columns: ['a', 'b'], separator: ';' }),
    ).toEqual([{ a: '1', b: 'x' }]);
  });

  it.each([1, 2, 3, 7, 1000])(
    'reads what writeCsv wrote, in chunks of %i bytes',
    async (size) => {
      const bytes = Buffer.from(await write(TRICKY));
      expect(await read(inChunks(bytes, size))).toEqual(TRICKY);
    },
  );

  it('converts rows with a schema, and reports those it refuses', async () => {
    const schema = z.object({ sku: z.string(), price: z.coerce.number() });
    const text = 'sku,price\na,1.5\n"b\nc",x\nd\ne,2\n';
    const problems: CsvError[] = [];
    const rows = readCsv(text, {
      schema,
      invalid: (error) => problems.push(error),
    });
    expectTypeOf(rows).toEqualTypeOf<
      AsyncGenerator<{ sku: string; price: number }, void>
    >();
    expect(await collect(rows)).toEqual([
      { sku: 'a', price: 1.5 },
      { sku: 'e', price: 2 },
    ]);
    expect(problems.map(({ line }) => line)).toEqual([3, 5]);
    expect(problems[0].message).toMatch(/^Line 3: price: /);
    expect(problems[1].problem).toBe('The row has 1 cells, not 2.');
    await expect(collect(readCsv(text, { schema }))).rejects.toThrow(CsvError);
  });

  it.each([
    ['a,a\n', 'Line 1: Two columns are named "a".'],
    ['a\n1\n"2', 'Line 3: A quote is not closed.'],
    ['a\n"1\n2"x\n', 'Line 3: Text follows a closing quote.'],
    [`a\n"${'x'.repeat(2000)}`, 'Line 2: The row is longer than 1024'],
  ])('refuses %j', async (text, message) => {
    const invalid = vi.fn();
    await expect(read(text, { invalid, maxRowSize: '1kb' })).rejects.toThrow(
      message,
    );
    expect(invalid).not.toHaveBeenCalled();
  });

  it('refuses separators that cannot work', async () => {
    await expect(read('a', { separator: '||' })).rejects.toThrow(TypeError);
    await expect(write([{ a: 1 }], { separator: '"' })).rejects.toThrow(
      TypeError,
    );
  });

  it('reads a row of very many cells in time', async () => {
    const names = Array.from({ length: 150_000 }, (_, index) => `c${index}`);
    const quoted = names.map((name) => `"${name}"`);

    const [row = {}] = await read(`${names.join()}\n${quoted.join()}\n`);

    expect(Object.keys(row)).toHaveLength(names.length);
    expect(row['c149999']).toBe('c149999');
    await expect(read(`${names.join()},c7\n`)).rejects.toThrow(
      'Two columns are named "c7".',
    );
  });
});

describe('readCsv, in small chunks', () => {
  it('reads each part of a long quoted row once', async () => {
    const quotes = '""'.repeat(200_000);
    const text = Buffer.from(`a,b\n"\n${quotes}",end\n1,2\n`);

    const rows = await read(inChunks(text, 4));

    expect(rows).toEqual([
      { a: `\n${'"'.repeat(200_000)}`, b: 'end' },
      { a: '1', b: '2' },
    ]);
  });

  it('gives a row as soon as it has arrived', async () => {
    const rows = readCsv(['a,b\n"1', '\n",', 'x"y', '\n', '"', '2",3\n']);

    expect(await collect(rows)).toEqual([
      { a: '1\n', b: 'x"y' },
      { a: '2', b: '3' },
    ]);
  });
});

describe('writeCsv', () => {
  it('writes values the way others read them', async () => {
    const rows = [
      { id: 1, at: new Date(0), tags: ['a', 'b'], ok: true, none: null },
      { id: -2n, at: undefined, tags: [], ok: false, none: undefined },
    ];
    expect(await write(rows)).toBe(
      'id,at,tags,ok,none\r\n1,1970-01-01T00:00:00.000Z,"[""a"",""b""]",true,\r\n-2,,[],false,\r\n',
    );
  });

  it('writes the columns asked for, also without rows', async () => {
    const rows = [{ id: 1, name: 'Ada', secret: 'x' }];
    expect(await write(rows, { columns: ['name', 'id'] })).toBe(
      'name,id\r\nAda,1\r\n',
    );
    expect(
      await write(rows, {
        columns: { id: 'Number', name: 'Full; name' },
        separator: ';',
      }),
    ).toBe('Number;"Full; name"\r\n1;Ada\r\n');
    expect(await write<{ id: number }>([], { columns: ['id'] })).toBe('id\r\n');
    expect(await write([])).toBe('');
  });

  it('keeps spreadsheets from running what users typed', async () => {
    const rows = [{ a: '=HYPERLINK("x")', b: -5, c: '-5', d: 'fine' }];
    expect(await write(rows, { spreadsheet: true })).toBe(
      `\uFEFFa,b,c,d\r\n"'=HYPERLINK(""x"")",-5,'-5,fine\r\n`,
    );
  });

  it('streams many rows in few chunks', async () => {
    const rows = Array.from({ length: 10_000 }, (_, id) => ({ id }));
    const chunks = await collect(writeCsv(rows));
    expect(chunks.length).toBeLessThan(10);
    expect(await read(chunks)).toHaveLength(10_000);
  });
});
