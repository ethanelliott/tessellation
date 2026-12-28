import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  deletedAt,
  id,
  integer,
  relations,
  table,
  text,
} from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import { afterEach, describe, expect, it } from 'vitest';

import { Database, provideDatabase } from '../../index.js';
import { sqliteSchema } from './schema-dialect.js';
import { migratedSchema } from './scratch.js';

const cooks = table('cooks', { id: id(), name: text() });

const recipeTable = table(
  'recipes',
  {
    id: id(),
    title: text(),
    body: text().nullable(),
    cookId: integer().default(1),
    deletedAt: deletedAt(),
  },
  { search: { columns: ['title', 'body'] } },
);

const { recipes, cookbooks } = relations(
  { recipes: recipeTable, cookbooks: cooks },
  {
    recipes: (r) => ({
      cook: r.one('cookbooks', 'cookId'),
    }),
    cookbooks: (r) => ({
      recipes: r.many('recipes', 'cookId'),
    }),
  },
);

const tables = [cookbooks, recipes];

const apps: Application[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function start(): Promise<Database> {
  const directory = mkdtempSync(join(tmpdir(), 'orm-search-'));
  directories.push(directory);
  await generateMigration({
    tables,
    current: await migratedSchema(directory),
    dialect: sqliteSchema,
    directory,
    name: 'create recipes',
  });
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        sqlite: {
          path: ':memory:',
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

async function seeded(): Promise<Database> {
  const db = await start();
  await db.from(cooks).insertMany([{ name: 'Ada' }, { name: 'Bob' }]);
  await db.from(recipes).insertMany([
    { title: 'Bread', body: 'Good with tomato soup.' },
    { title: 'Tomato soup', body: null },
    { title: 'Onion soup', body: 'Slow, 100% onions.' },
    { title: 'Tomato salad', body: 'Fresh. No soup needed.' },
    { title: 'Apple pie', body: "It's a pie_chart.", cookId: 2 },
  ]);
  return db;
}

describe('search()', () => {
  it('finds what someone typed, the best match first', async () => {
    const db = await seeded();
    const search = async (query: string): Promise<string[]> =>
      (await db.from(recipes).search(query)).map(({ title }) => title);
    const [best, ...others] = await search('tomato soup');
    expect(best).toBe('Tomato soup');
    expect(others.sort()).toEqual(['Bread', 'Tomato salad']);
    expect(await search('"TOMATO soup"')).toEqual(['Tomato soup', 'Bread']);
    expect(await search('soup -tomato')).toEqual(['Onion soup']);
    expect((await search('onion or pie')).sort()).toEqual([
      'Apple pie',
      'Onion soup',
    ]);
    expect(await search('nothing')).toEqual([]);
    for (const odd of ['', '  ', '-', '%', '"', "'", 'or', '\\', '&|!():*']) {
      expect(await search(odd)).toEqual([]);
    }
    expect(await search("it's")).toEqual(['Apple pie']);
  });

  it('looks for the first words of a long search only', async () => {
    const db = await seeded();
    const search = async (query: string): Promise<string[]> =>
      (await db.from(recipes).search(query)).map(({ title }) => title);
    expect(await search(`${'zz or '.repeat(31)}pie`)).toEqual(['Apple pie']);
    expect(await search(`${'zz or '.repeat(32)}pie`)).toEqual([]);
    expect(await search(`${'z'.repeat(249)} or pie`)).toEqual(['Apple pie']);
    expect(await search(`${'z'.repeat(256)} or pie`)).toEqual([]);
    expect(await search('zz or '.repeat(1000))).toEqual([]);
  });

  it('takes conditions, columns, relations and pages, and skips deleted rows', async () => {
    const db = await seeded();
    const repository = db.from(recipes);
    expect(
      await repository.search('soup', {
        where: { body: null },
        select: ['title'],
        with: { cook: { select: ['name'] } },
      }),
    ).toEqual([{ title: 'Tomato soup', cook: { name: 'Ada' } }]);
    const all = await repository.search('soup', { select: ['id'] });
    const second = await repository.search('soup', {
      select: ['id'],
      limit: 1,
      offset: 1,
    });
    expect(second).toEqual(all.slice(1, 2));
    await repository.delete({ title: 'Tomato soup' });
    expect(await repository.search('soup')).toHaveLength(3);
    expect(await repository.withDeleted().search('soup')).toHaveLength(4);
  });

  it('filters anywhere a where goes', async () => {
    const db = await seeded();
    const repository = db.from(recipes);
    expect(await repository.count({ matches: 'soup' })).toBe(4);
    expect(
      await repository.count({ not: { matches: 'soup' }, cookId: 2 }),
    ).toBe(1);
    const page = await repository.page({
      where: { matches: 'soup' },
      orderBy: { title: 'asc' },
      limit: 2,
    });
    expect(page.items.map(({ title }) => title)).toEqual([
      'Bread',
      'Onion soup',
    ]);
    const cook = await db.from(cookbooks).find({
      where: { recipes: { some: { matches: 'apple pie' } } },
    });
    expect(cook).toMatchObject([{ name: 'Bob' }]);
    await expect(db.from(cookbooks).count({ matches: 'x' })).rejects.toThrow(
      'cooks needs the search option',
    );
    expect(
      await repository.update({ matches: 'pie' }, { body: '' }),
    ).toHaveLength(1);
  });
});
