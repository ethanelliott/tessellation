import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  runCommand,
} from '@tessellation/core';
import type { Migrations } from '@tessellation/orm';
import { runSchemaCommand } from '@tessellation/orm/dialect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { provideDatabase } from '../index.js';
import { sqliteCommand } from './orm/command.js';

let root: string;
let migrations: string;
let index: string;
let lines: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sqlite-index-'));
  migrations = join(root, 'migrations');
  index = join(migrations, 'index.ts');
  lines = [];
  mkdirSync(migrations);
  const orm = join(import.meta.dirname, '../../../orm/src/index.ts');
  writeFileSync(
    join(root, 'schema.ts'),
    `import { id, table, text } from '${orm}';\nexport const notes = table('notes', { id: id(), body: text() });\n`,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function run(command: string, ...args: string[]): Promise<number> {
  lines = [];
  return runSchemaCommand(
    [
      command,
      ...args,
      '--schema',
      join(root, 'schema.ts'),
      '--migrations',
      migrations,
    ],
    sqliteCommand({ directory: root, env: {} }),
    { out: (line) => lines.push(line), error: (line) => lines.push(line) },
  );
}

async function listed(): Promise<Migrations> {
  const copy = join(migrations, `../migrations-${lines.length}.ts`);
  writeFileSync(
    copy,
    readFileSync(index, 'utf8').replaceAll("from './", `from '${migrations}/`),
  );
  const loaded = (await import(pathToFileURL(copy).href)) as {
    migrations: Migrations;
  };
  return loaded.migrations;
}

describe('the index command', () => {
  it('lists every migration, and generate adds to it', async () => {
    const backfill = "insert into notes (body) values ('`${it}` \\ ''s');\r\n";
    writeFileSync(join(migrations, '0000_first.sql'), backfill);
    await expect(run('index')).resolves.toBe(0);
    expect(lines).toEqual([`Wrote ${index}`]);
    expect(await listed()).toEqual({
      '0000_first.sql': backfill.replace('\r\n', '\n'),
    });

    rmSync(join(migrations, '0000_first.sql'));
    await expect(run('generate', 'create notes')).resolves.toBe(0);
    expect(lines).toContain(`Updated ${index}`);
    const files = await listed();
    expect(Object.keys(files)).toEqual(['0001_create_notes.ts']);
    expect(files['0001_create_notes.ts']).toMatchObject({
      up: expect.any(Function),
      down: expect.any(Function),
    });
    await expect(run('check')).resolves.toBe(0);
  });

  it('makes check fail when the list is out of date', async () => {
    await run('generate', 'create notes');
    writeFileSync(join(migrations, '0002_old.sql'), 'select 1;');
    writeFileSync(join(migrations, '0003_gone.sql'), 'select 1;');
    await run('index');
    writeFileSync(join(migrations, '0002_old.sql'), 'select 2;');
    rmSync(join(migrations, '0003_gone.sql'));
    writeFileSync(join(migrations, '0004_new.sql'), 'select 4;');

    await expect(run('check')).resolves.toBe(1);

    expect(lines).toEqual([
      'The migrations produce the tables.',
      `0004_new.sql is not in ${index}`,
      `0002_old.sql has changed since it was put in ${index}`,
      `0003_gone.sql is in ${index}, but there is no such file`,
      'Write the list again with: tessellation-sqlite index',
    ]);
  });

  it('is not written unless asked for, nor over a list of your own', async () => {
    await run('generate', 'create notes');
    expect(existsSync(index)).toBe(false);

    writeFileSync(index, 'export const migrations = {};\n');
    await expect(run('index')).resolves.toBe(1);
    expect(lines.join()).toContain('was not written by this command');
    await expect(run('check')).resolves.toBe(1);
    expect(lines).toContain(`0001_create_notes.ts is not in ${index}`);
  });
});

describe('migrations given in code that leave some out', () => {
  it('are reported on start and by doctor', async () => {
    writeFileSync(join(migrations, '0001_a.sql'), 'select 1;');
    writeFileSync(join(migrations, '0002_backfill.sql'), 'select 2;');
    const logs: LogRecord[] = [];
    const application = (
      directory: string,
    ): ReturnType<typeof createApplication> =>
      createApplication({
        providers: [
          provideConfigValues({
            sqlite: { path: ':memory:', migrations: directory },
          }),
          provide(LOG_SINK, {
            useValue: { write: (record) => logs.push(record) },
          }),
          provideDatabase({ migrations: { '0001_a.sql': 'select 1;' } }),
        ],
      });
    const warnings = (): LogRecord[] =>
      logs.filter(({ message }) => message.includes('missing from the list'));

    {
      await using app = application(migrations);
      await app.start();
      expect(warnings()).toMatchObject([
        { fields: { migrations: ['0002_backfill.sql'] } },
      ]);

      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      expect(await runCommand(app, ['doctor'])).toBe(1);
      expect(write.mock.calls.join('')).toContain(
        'which are never applied: 0002_backfill.sql.',
      );
    }
    logs.length = 0;
    await using elsewhere = application(join(root, 'not-in-the-image'));
    await elsewhere.start();
    expect(warnings()).toEqual([]);
  });
});
