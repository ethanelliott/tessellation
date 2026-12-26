import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  createApplication,
  provideConfigValues,
  runCommand,
} from '@tessellation/core';
import { id, table, text } from '@tessellation/orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type DatabaseOptions, provideDatabase } from '../index.js';

const items = table('items', { id: id(), name: text() });

let out = '';
let directory: string;
let file: string;

beforeEach(() => {
  out = '';
  directory = mkdtempSync(join(tmpdir(), 'sqlite-doctor-'));
  file = join(directory, 'data', 'app.db');
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += stripVTControlCharacters(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function application(
  sqlite: Record<string, unknown> = {},
  options: DatabaseOptions = {},
): ReturnType<typeof createApplication> {
  return createApplication({
    providers: [
      provideConfigValues({
        sqlite: { path: file, migrations: directory, ...sqlite },
        logging: { level: 'error' },
      }),
      provideDatabase({ tables: [items], ...options }),
    ],
  });
}

async function doctor(
  sqlite: Record<string, unknown> = {},
  ...args: string[]
): Promise<number> {
  out = '';
  await using app = application(sqlite);
  return await runCommand(app, ['doctor', ...args]);
}

function migration(name: string, sql: string): void {
  writeFileSync(join(directory, name), sql);
}

describe('doctor, with provideDatabase()', () => {
  it('leaves the database alone unless asked to connect', async () => {
    migration('001_items.sql', 'select 1;');
    expect(await doctor()).toBe(0);
    expect(out).toContain('Nothing to fix.');
  });

  it('says what the first start would apply, without creating the file', async () => {
    migration('001_items.sql', 'select 1;');
    expect(await doctor({}, '--connect')).toBe(0);
    expect(out).toContain(
      '! Starting the application will change sqlite with these migrations: 001_items.sql.',
    );
    expect(existsSync(join(directory, 'data'))).toBe(false);
  });

  it('compares the database with the migrations and the tables', async () => {
    migration('001_items.sql', 'create table items (id integer primary key);');
    await using app = application();
    await app.start();
    await app.stop();

    expect(await doctor({}, '--connect')).toBe(0);
    expect(out).toMatch(/! The database sqlite differs .*name/);
    expect(await doctor({ schemaCheck: 'fail' }, '--connect')).toBe(1);

    migration('002_name.sql', 'alter table items add column name text;');
    expect(await doctor({}, '--connect')).toBe(0);
    expect(out).toContain('these migrations: 002_name.sql.');
    expect(out).not.toContain('differs');

    migration('001_items.sql', 'select 2;');
    expect(await doctor({}, '--connect')).toBe(1);
    expect(out).toMatch(/✗ Migrations of sqlite changed .*: 001_items\.sql\./);

    rmSync(join(directory, '001_items.sql'));
    expect(await doctor({}, '--connect')).toBe(0);
    expect(out).toMatch(/! Migrations applied to sqlite .*: 001_items\.sql\./);
  });

  it('knows migrations given in code', async () => {
    const create = 'create table items (id integer primary key, name text);';
    const examine = async (
      migrations: DatabaseOptions['migrations'],
    ): Promise<void> => {
      out = '';
      await using app = application({}, { migrations });
      expect(await runCommand(app, ['doctor', '--connect'])).toBe(0);
    };

    await examine({ '001_items.sql': create });
    expect(out).toContain('with these migrations: 001_items.sql.');

    await using app = application(
      {},
      { migrations: { '001_items.sql': create } },
    );
    await app.start();
    await app.stop();
    await examine({ '001_items.sql': create, '002_more.sql': 'select 1;' });
    expect(out).toContain('with these migrations: 002_more.sql.');
  });

  it('advises against a database in memory', async () => {
    expect(await doctor({ path: ':memory:' }, '--connect')).toBe(0);
    expect(out).toContain('! The database sqlite is in memory');
  });
});
