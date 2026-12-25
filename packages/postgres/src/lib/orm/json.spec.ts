import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import {
  anyOf,
  type AnyTable,
  between,
  contains,
  gte,
  id,
  json,
  like,
  lt,
  matching,
  ne,
  overlaps,
  table,
  text,
  type Where,
} from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  inject as provided,
} from 'vitest';

import { Database, provideDatabase } from '../../index.js';
import { postgresSchema } from './schema-dialect.js';
import { migratedSchemaAt } from './scratch.js';

const server = provided('postgresUrl');
const schema = `json_${randomHex(6)}`;
const url = `${server}?options=${encodeURIComponent(`-c search_path=${schema}`)}`;
const admin = new pg.Client(server);
const apps: Application[] = [];
const directories: string[] = [];

beforeAll(async () => {
  await admin.connect();
});

beforeEach(async () => {
  await admin.query(`drop schema if exists ${schema} cascade`);
  await admin.query(`create schema ${schema}`);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await admin.query(`drop schema if exists ${schema} cascade`);
  await admin.end();
});

async function generate(
  tables: readonly AnyTable[],
  directory: string,
  name: string,
): Promise<string> {
  const generated = await generateMigration({
    tables,
    current: await migratedSchemaAt(url, directory),
    dialect: postgresSchema,
    directory,
    name,
  });
  return generated?.source ?? '';
}

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'json-'));
  directories.push(directory);
  return directory;
}

async function start(
  tables: readonly AnyTable[],
  migrations: string,
): Promise<Database> {
  const app = createApplication({
    providers: [
      provideConfigValues({ postgres: { url, max: 1 } }),
      provideDatabase({ tables, migrations, checkSchema: 'fail' }),
    ],
  });
  apps.push(app);
  await app.start();
  return app.injector.get(Database);
}

interface Settings {
  theme: 'dark' | 'light';
  editor?: { fontSize: number; wrap: boolean; font: string | null };
  tags: string[];
  'odd key'?: string;
}

const users = table('users', {
  id: id(),
  name: text(),
  settings: json<Settings>(),
  scores: json<number[]>().nullable(),
});

async function seeded(): Promise<
  (where: Where<typeof users>) => Promise<string[]>
> {
  const migrations = scratch();
  await generate([users], migrations, 'create users');
  const db = await start([users], migrations);
  await db.from(users).insertMany([
    {
      name: 'ada',
      settings: {
        theme: 'dark',
        editor: { fontSize: 14, wrap: true, font: null },
        tags: ['a', 'b'],
      },
      scores: [1, 2.5],
    },
    {
      name: 'bo',
      settings: {
        theme: 'light',
        editor: { fontSize: 9, wrap: false, font: 'Fira Code' },
        tags: ['b'],
        'odd key': 'x',
      },
    },
    { name: 'cy', settings: { theme: 'dark', tags: [] }, scores: [] },
  ]);
  return async (where) => {
    const rows = await db.from(users).find({ where, orderBy: { id: 'asc' } });
    return rows.map(({ name }) => name);
  };
}

describe('json filters', () => {
  it('finds rows by values within a json column', async () => {
    const names = await seeded();
    const editor = (
      pattern: NonNullable<Parameters<typeof matching<Settings>>[0]['editor']>,
    ): Promise<string[]> => names({ settings: matching({ editor: pattern }) });

    expect(await names({ settings: matching({ theme: 'dark' }) })).toEqual([
      'ada',
      'cy',
    ]);
    expect(await names({ settings: matching({ theme: ne('dark') }) })).toEqual([
      'bo',
    ]);
    expect(
      await names({ settings: matching({ 'odd key': anyOf(['x', 'y']) }) }),
    ).toEqual(['bo']);
    expect(await editor({ fontSize: gte(10) })).toEqual(['ada']);
    expect(await editor({ fontSize: lt(10), wrap: false })).toEqual(['bo']);
    expect(await editor({ fontSize: between(9, 14) })).toEqual(['ada', 'bo']);
    expect(await editor({ font: like('Fira%') })).toEqual(['bo']);
    expect(await editor({ font: null })).toEqual(['ada', 'cy']);
    expect(await names({ settings: matching({ editor: null }) })).toEqual([
      'cy',
    ]);
    expect(await names({ settings: matching({}) })).toHaveLength(3);
    expect(
      await names({
        not: { settings: matching({ theme: 'dark' }) },
        name: 'bo',
      }),
    ).toEqual(['bo']);
  });

  it('finds rows by lists within a json column, or a list that is one', async () => {
    const names = await seeded();
    const tagged = (
      tags: ReturnType<typeof contains<string>>,
    ): Where<typeof users> => ({
      settings: matching({ tags }),
    });
    expect(await names(tagged(contains(['b'])))).toEqual(['ada', 'bo']);
    expect(await names(tagged(contains(['a', 'b'])))).toEqual(['ada']);
    expect(await names(tagged(contains([])))).toHaveLength(3);
    expect(await names(tagged(overlaps(['a', 'z'])))).toEqual(['ada']);
    expect(await names(tagged(overlaps([])))).toEqual([]);
    expect(await names({ scores: contains([2.5]) })).toEqual(['ada']);
    expect(await names({ scores: overlaps([3, 1]) })).toEqual(['ada']);
    expect(await names({ settings: { theme: 'dark', tags: [] } })).toEqual([
      'cy',
    ]);
  });

  it('refuses what it cannot compare', async () => {
    const names = await seeded();
    await expect(
      // @ts-expect-error a list takes contains() or overlaps()
      names({ settings: matching({ tags: ['a'] }) }),
    ).rejects.toThrow('Compare the list tags with contains([...]).');
    await expect(
      // @ts-expect-error a theme is dark or light
      names({ settings: matching({ theme: 5 }) }),
    ).resolves.toEqual([]);
    await expect(
      // @ts-expect-error name is not json
      names({ name: matching({ first: 'ada' }) }),
    ).rejects.toThrow('matching() is for json columns, not name.');
  });
});
