import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { type DatabaseChoice, scaffold } from '../index.js';

const WORKSPACE = resolve(import.meta.dirname, '../../../..');
const SCRATCH = resolve(import.meta.dirname, '../../out-tsc/scaffold');
const PACKAGES = ['core', 'http', 'orm', 'sqlite', 'postgres', 'oracle'];

const Manifest = z.object({
  name: z.string(),
  scripts: z.record(z.string(), z.string()),
  dependencies: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
});

function manifest(directory: string): z.infer<typeof Manifest> {
  return Manifest.parse(
    JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
  );
}

function linkWorkspacePackages(directory: string): void {
  const scope = join(directory, 'node_modules/@tessellation');
  mkdirSync(scope, { recursive: true });
  for (const name of PACKAGES) {
    symlinkSync(join(WORKSPACE, 'packages', name), join(scope, name));
  }
}

function run(directory: string, script: string, args: string[]): string {
  return execFileSync(
    process.execPath,
    [join(WORKSPACE, 'node_modules', script), ...args],
    {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
    },
  );
}

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe('scaffold', () => {
  const temporary = (): string =>
    join(mkdtempSync(join(tmpdir(), 'tessellation-new-')), 'notes');

  it('writes an application with a SQLite database by default', () => {
    const directory = temporary();

    const files = scaffold({ directory });

    expect(files).toEqual(
      expect.arrayContaining([
        'package.json',
        'config/application-dev.yaml',
        'src/main.ts',
        'src/app.spec.ts',
        'migrations/0001_create_notes.ts',
      ]),
    );
    const { name, dependencies, devDependencies, scripts } =
      manifest(directory);
    expect(name).toBe('notes');
    expect(Object.keys(dependencies)).toEqual([
      '@tessellation/core',
      '@tessellation/http',
      '@tessellation/orm',
      '@tessellation/sqlite',
      'zod',
    ]);
    expect(devDependencies).toHaveProperty('@tessellation/cli');
    expect(scripts['dev']).toBe('tessellation dev');
    expect(
      readFileSync(join(directory, 'config/application.yaml'), 'utf8'),
    ).toContain('path: ${env:DATA_DIR:-data}/notes.db');
  });

  it('leaves the database out with none', () => {
    const directory = temporary();

    const files = scaffold({ directory, database: 'none' });

    expect(files).not.toContain('src/schema.ts');
    expect(Object.keys(manifest(directory).dependencies)).toEqual([
      '@tessellation/core',
      '@tessellation/http',
      'zod',
    ]);
  });

  it('writes commands for the package manager in use', () => {
    const directory = temporary();

    scaffold({ directory, packageManager: 'pnpm' });

    const readme = readFileSync(join(directory, 'README.md'), 'utf8');
    expect(readme).toContain('`pnpm dev`');
    expect(readme).toContain('pnpm exec tessellation-sqlite generate');
  });

  it('refuses a directory that is not empty, and invalid names', () => {
    const directory = temporary();
    mkdirSync(directory);
    writeFileSync(join(directory, 'keep.txt'), '');

    expect(() => scaffold({ directory })).toThrow('is not empty');
    expect(() => scaffold({ directory: temporary(), name: 'My App' })).toThrow(
      'not a valid package name',
    );
  });

  it.each<DatabaseChoice>(['sqlite', 'postgres', 'oracle', 'none'])(
    'writes a %s application that type-checks and passes its tests',
    (database) => {
      const directory = join(SCRATCH, database);
      rmSync(directory, { recursive: true, force: true });
      scaffold({ directory, database, name: `app-${database}` });
      linkWorkspacePackages(directory);

      run(directory, 'typescript/bin/tsc', ['-p', '.']);
      const output = run(directory, 'vitest/vitest.mjs', ['run']);

      expect(output).toMatch(
        database === 'postgres' || database === 'oracle'
          ? /2 skipped/
          : /Tests\s+\d+ passed/,
      );
    },
  );
});
