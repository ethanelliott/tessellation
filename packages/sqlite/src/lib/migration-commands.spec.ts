import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  provideCommand,
  provideConfigValues,
  type Provider,
  runCommand,
} from '@tessellation/core';
import type { Migrations } from '@tessellation/orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineDatabase, provideDatabase } from '../index.js';

const Reporting = defineDatabase('reporting');
const migrations: Migrations = {
  '0001_notes.ts': {
    up: async (db) => {
      await db.query('create table notes (id integer primary key)');
    },
    down: async (db) => {
      await db.query('drop table notes');
    },
  },
  '0002_body.ts': {
    up: async (db) => {
      await db.query('alter table notes add column body text');
    },
    down: async (db) => {
      await db.query('alter table notes drop column body');
    },
  },
};

let out = '';
let directory: string;

beforeEach(() => {
  out = '';
  directory = mkdtempSync(join(tmpdir(), 'sqlite-commands-'));
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk).replaceAll(/\d{4}-\S+Z/g, '<time>');
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function application(...providers: Provider[]): Application {
  return createApplication({
    providers: [
      provideConfigValues({
        sqlite: { path: join(directory, 'data', 'app.db') },
        logging: { level: 'error' },
      }),
      ...providers,
    ],
  });
}

async function run(app: Application, ...args: string[]): Promise<string> {
  out = '';
  await using running = app;
  expect(await runCommand(running, args)).toBe(0);
  return out;
}

async function startOnce(...providers: Provider[]): Promise<void> {
  await using app = application(...providers);
  await app.start();
}

describe('the commands of an application with migrations', () => {
  it('undoes migrations without applying them again', async () => {
    const main = provideDatabase({ migrations });
    await startOnce(main);

    expect(await run(application(main), 'migrations')).toBe(
      'sqlite\n  applied  0001_notes.ts  <time>\n  applied  0002_body.ts  <time>\n',
    );
    expect(await run(application(main), 'rollback')).toBe(
      'Rolled back 0002_body.ts\n',
    );
    expect(await run(application(main), 'migrations')).toBe(
      'sqlite\n  applied  0001_notes.ts  <time>\n  pending  0002_body.ts\n',
    );
    expect(await run(application(main), 'rollback', '--steps', '5')).toBe(
      'Rolled back 0001_notes.ts\n',
    );
    expect(await run(application(main), 'rollback')).toBe(
      'No migration is applied to sqlite.\n',
    );
  });

  it('looks at a new database without creating it', async () => {
    const main = provideDatabase({ migrations });

    expect(await run(application(main), 'migrations')).toBe(
      'sqlite\n  pending  0001_notes.ts\n  pending  0002_body.ts\n',
    );
    expect(await run(application(main), 'rollback')).toBe(
      'No migration is applied to sqlite.\n',
    );
    expect(existsSync(join(directory, 'data'))).toBe(false);
  });

  it('picks one of several databases', async () => {
    writeFileSync(
      join(directory, '0001_totals.sql'),
      'create table t (id int);',
    );
    const both = [
      ...provideDatabase({ migrations }),
      ...provideDatabase(Reporting, {
        path: join(directory, 'reporting.db'),
        migrations: directory,
      }),
    ];
    await startOnce(...both);

    expect(await run(application(...both), 'migrations')).toBe(
      'sqlite\n  applied  0001_notes.ts  <time>\n  applied  0002_body.ts  <time>\nreporting\n  applied  0001_totals.sql  <time>\n',
    );
    await expect(run(application(...both), 'rollback')).rejects.toThrow(
      'Say which database to roll back with --database: sqlite, reporting.',
    );
    await expect(
      run(application(...both), 'rollback', '--database', 'other'),
    ).rejects.toThrow('There is no database "other", only sqlite, reporting.');
    await expect(
      run(application(...both), 'rollback', '--database', 'reporting'),
    ).rejects.toThrow('it has no down step');
    expect(
      await run(application(...both), 'rollback', '--database', 'sqlite'),
    ).toBe('Rolled back 0002_body.ts\n');
  });

  it('refuses what it cannot do', async () => {
    await expect(
      run(
        application(provideDatabase({ migrations })),
        'rollback',
        '--steps',
        '0',
      ),
    ).rejects.toThrow(
      '--steps has to be a whole number of 1 or more, not "0".',
    );
    await expect(
      run(application(provideDatabase()), 'migrations'),
    ).rejects.toThrow('There are no migrations for sqlite.');
  });

  it('leaves the names to commands of the application', async () => {
    const own = provideCommand({
      name: 'rollback',
      run: async () => {
        process.stdout.write('my own');
        return Promise.resolve();
      },
    });

    expect(
      await run(application(own, provideDatabase({ migrations })), 'rollback'),
    ).toBe('my own');
  });
});
