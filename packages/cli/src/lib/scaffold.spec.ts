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

import {
  type DatabaseChoice,
  scaffold,
  type ScaffoldOptions,
} from '../index.js';

const WORKSPACE = resolve(import.meta.dirname, '../../../..');
const SCRATCH = resolve(import.meta.dirname, '../../out-tsc/scaffold');
const PACKAGES = [
  'accounts',
  'admin',
  'core',
  'http',
  'mail',
  'orm',
  'sqlite',
  'postgres',
  'oracle',
];
const DEV = { TESSELLATION_PROFILES: 'dev' };
const PROD = { TESSELLATION_PROFILES: 'prod' };
const POSTGRES_URL = process.env['POSTGRES_URL'];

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

const Peers = z.object({
  peerDependencies: z.record(z.string(), z.string()).default({}),
  peerDependenciesMeta: z
    .record(z.string(), z.object({ optional: z.boolean() }))
    .default({}),
});

function requiredPeers(name: string): string[] {
  const path = name.replace(/^@tessellation\//, '../packages/');
  const { peerDependencies, peerDependenciesMeta } = Peers.parse(
    JSON.parse(
      readFileSync(
        join(WORKSPACE, 'node_modules', path, 'package.json'),
        'utf8',
      ),
    ),
  );
  const optional = new Set(
    Object.entries(peerDependenciesMeta)
      .filter(([, meta]) => meta.optional)
      .map(([peer]) => peer),
  );
  return Object.keys(peerDependencies).filter((peer) => !optional.has(peer));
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
  paths: string[],
  env: Record<string, string>,
): Promise<Record<string, number>> {
  const port = await freePort();
  const app = spawn(process.execPath, ['src/main.ts'], {
    cwd: directory,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(port),
      HEALTH_PORT: String(await freePort()),
      ...env,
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
      'uWebSockets.js',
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
      'uWebSockets.js',
      'zod',
    ]);
  });

  it('writes commands for the package manager in use', () => {
    const directory = temporary();

    scaffold({ directory, packageManager: 'pnpm' });

    const readme = readFileSync(join(directory, 'README.md'), 'utf8');
    expect(readme).toContain('`pnpm dev`');
    expect(readme).toContain('pnpm exec tessellation db generate');
  });

  it('adds the packages and modules of the options chosen', () => {
    const directory = temporary();

    const files = scaffold({ directory, admin: true, jobs: true });

    expect(files).toEqual(
      expect.arrayContaining([
        '.env',
        'src/account-pages.ts',
        'src/accounts.ts',
        'src/admin.ts',
        'src/jobs.ts',
        'migrations/0001_create_users.ts',
        'migrations/0002_create_notes.ts',
      ]),
    );
    expect(Object.keys(manifest(directory).dependencies)).toEqual([
      '@tessellation/accounts',
      '@tessellation/admin',
      '@tessellation/core',
      '@tessellation/http',
      '@tessellation/mail',
      '@tessellation/orm',
      '@tessellation/sqlite',
      'uWebSockets.js',
      'zod',
    ]);
    const env = readFileSync(join(directory, '.env'), 'utf8');
    expect(env).toMatch(/^ENCRYPTION_KEY=[\w+/]{43}=\n$/);
    expect(readFileSync(join(directory, '.gitignore'), 'utf8')).toContain(
      '\n.env\n',
    );
  });

  it('depends on what its packages need beside them, for package managers that do not add it', () => {
    const directory = temporary();
    scaffold({ directory, admin: true, jobs: true });

    const { dependencies, devDependencies } = manifest(directory);
    const names = Object.keys({ ...dependencies, ...devDependencies });
    const published = names.filter((name) => name !== 'uWebSockets.js');
    expect(names).toEqual(
      expect.arrayContaining(published.flatMap((name) => requiredPeers(name))),
    );
  });

  it('adds the uWebSockets.js that the HTTP package is tested with', () => {
    const directory = temporary();
    scaffold({ directory });
    const http = z
      .object({ devDependencies: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          readFileSync(join(WORKSPACE, 'packages/http/package.json'), 'utf8'),
        ),
      );
    const tested = http.devDependencies['uWebSockets.js'];
    const guides = ['packages/http/README.md', 'docs/getting-started.md'];

    expect(manifest(directory).dependencies['uWebSockets.js']).toBe(tested);
    for (const guide of guides) {
      expect(readFileSync(join(WORKSPACE, guide), 'utf8')).toContain(
        `pnpm add uWebSockets.js@${tested}\n`,
      );
    }
  });

  it('refuses options that need a database or accounts', () => {
    const directory = temporary();
    expect(() =>
      scaffold({ directory, database: 'none', accounts: true }),
    ).toThrow('Accounts need a database.');
    expect(() => scaffold({ directory, database: 'none', jobs: true })).toThrow(
      'Jobs need a database.',
    );
    expect(() => scaffold({ directory, admin: true, accounts: false })).toThrow(
      'needs accounts',
    );
  });

  it.each([
    ['npm', 'RUN npm ci --omit=dev', 'npx', 'npm run test'],
    ['pnpm', 'pnpm-workspace.yaml ./', 'pnpm exec', 'pnpm test'],
    ['yarn', 'COPY package.json yarn.lock', 'yarn', 'yarn test'],
    ['bun', 'FROM oven/bun', 'bunx', 'bun run test'],
  ])('writes an image and a workflow for %s', (...row) => {
    const [manager, image, execute, test] = row;
    const directory = temporary();

    const files = scaffold({
      directory,
      database: 'postgres',
      name: '@acme/notes',
      packageManager: manager,
    });

    const text = (path: string): string =>
      readFileSync(join(directory, path), 'utf8');
    expect(text('Dockerfile')).toContain(image);
    const workflow = text('.github/workflows/ci.yml');
    expect(workflow).toContain(`run: ${execute} tessellation db check`);
    expect(workflow).toContain(`run: ${test}\n`);
    expect(workflow).toContain(`run: ${execute} tessellation doctor\n`);
    expect(workflow).toContain('image: postgres:');
    expect(text('README.md')).toContain('docker build -t notes .');
    expect(files.includes('pnpm-workspace.yaml')).toBe(manager === 'pnpm');
    for (const path of files) {
      expect(text(path)).not.toMatch(/__[A-Z_]+__/);
    }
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

  it.each<[string, DatabaseChoice, Partial<ScaffoldOptions>]>([
    ['sqlite', 'sqlite', {}],
    ['postgres', 'postgres', {}],
    ['oracle', 'oracle', {}],
    ['none', 'none', {}],
    ['sqlite with accounts', 'sqlite', { accounts: true }],
    ['sqlite with jobs', 'sqlite', { jobs: true }],
    ['sqlite with everything', 'sqlite', { admin: true, jobs: true }],
    ['postgres with everything', 'postgres', { admin: true, jobs: true }],
    ['oracle with everything', 'oracle', { admin: true, jobs: true }],
  ])(
    'writes an application for %s that type-checks and passes its tests',
    (label, database, options) => {
      const directory = join(SCRATCH, label.replaceAll(' ', '-'));
      rmSync(directory, { recursive: true, force: true });
      scaffold({ directory, database, name: 'app', ...options });
      linkWorkspacePackages(directory);

      run(directory, 'typescript/bin/tsc', [
        '-p',
        '.',
        '--noUncheckedIndexedAccess',
      ]);
      const output = run(directory, 'vitest/vitest.mjs', ['run']);

      expect(output).toMatch(
        database === 'postgres' || database === 'oracle'
          ? /2 skipped/
          : /Tests\s+\d+ passed/,
      );
    },
  );

  it.each<[DatabaseChoice, boolean, string[]]>([
    ['sqlite', false, []],
    ['sqlite', true, []],
    ['postgres', false, ['--url', POSTGRES_URL ?? '']],
    ['postgres', true, ['--url', POSTGRES_URL ?? '']],
  ])(
    'writes migrations that produce the tables on %s, with accounts: %s',
    (database, accounts, options) => {
      if (database === 'postgres' && POSTGRES_URL === undefined) {
        return;
      }
      const directory = join(SCRATCH, `migrated-${database}-${accounts}`);
      rmSync(directory, { recursive: true, force: true });
      scaffold({ directory, database, accounts });
      linkWorkspacePackages(directory);

      const output = execFileSync(
        process.execPath,
        [
          join(WORKSPACE, 'packages/cli/dist/bin/tessellation.js'),
          'db',
          'check',
          ...options,
        ],
        {
          cwd: directory,
          encoding: 'utf8',
          env: { ...process.env, ENCRYPTION_KEY: 'unused' },
        },
      );

      expect(output).toContain('The migrations produce the tables.');
    },
  );

  it('lets people sign in to an application with accounts', async () => {
    const directory = join(SCRATCH, 'started-accounts');
    rmSync(directory, { recursive: true, force: true });
    scaffold({ directory, admin: true, jobs: true });
    linkWorkspacePackages(directory);
    const key = Buffer.alloc(32, 1).toString('base64');

    expect(
      await startedStatuses(
        directory,
        ['/', '/sign-in', '/sign-up', '/assets/account.js', '/api/notes'],
        { ...DEV, ENCRYPTION_KEY: key },
      ),
    ).toEqual({
      '/': 200,
      '/sign-in': 200,
      '/sign-up': 200,
      '/assets/account.js': 200,
      '/api/notes': 401,
    });
  });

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

      expect(await startedStatuses(directory, paths, DEV)).toEqual({
        [route]: 200,
        '/docs': 200,
        '/docs/openapi.json': 200,
        '/dashboard': 200,
      });
      expect(await startedStatuses(directory, paths, PROD)).toEqual({
        [route]: 200,
        '/docs': 404,
        '/docs/openapi.json': 404,
        '/dashboard': 404,
      });
    },
  );
});
