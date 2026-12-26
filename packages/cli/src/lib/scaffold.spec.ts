import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';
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

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (address === null || typeof address === 'string') {
    throw new Error('The server has no port.');
  }
  return address.port;
}

async function startedStatuses(
  directory: string,
  profile: string,
  paths: string[],
): Promise<Record<string, number>> {
  const port = await freePort();
  const app = spawn(process.execPath, ['src/main.ts'], {
    cwd: directory,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(port),
      HEALTH_PORT: String(await freePort()),
      TESSELLATION_PROFILES: profile,
    },
  });
  try {
    const url = `http://localhost:${port}`;
    await vi.waitFor(() => fetch(url), { timeout: 15_000, interval: 50 });
    const statuses: Record<string, number> = {};
    for (const path of paths) {
      statuses[path] = (await fetch(url + path)).status;
    }
    return statuses;
  } finally {
    const exited = once(app, 'exit');
    app.kill('SIGKILL');
    await exited;
  }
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
    expect(scripts['start']).toBe('node --enable-source-maps src/main.ts');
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

  it.each<[DatabaseChoice, string]>([
    ['sqlite', '/api/notes'],
    ['none', '/api/hello'],
  ])(
    'writes a %s application with its docs and dashboard only in development',
    async (database, route) => {
      const directory = join(SCRATCH, `started-${database}`);
      rmSync(directory, { recursive: true, force: true });
      scaffold({ directory, database, name: 'started' });
      linkWorkspacePackages(directory);
      const paths = [route, '/docs', '/docs/openapi.json', '/dashboard'];

      expect(await startedStatuses(directory, 'dev', paths)).toEqual({
        [route]: 200,
        '/docs': 200,
        '/docs/openapi.json': 200,
        '/dashboard': 200,
      });
      expect(await startedStatuses(directory, 'prod', paths)).toEqual({
        [route]: 200,
        '/docs': 404,
        '/docs/openapi.json': 404,
        '/dashboard': 404,
      });
    },
  );
});
