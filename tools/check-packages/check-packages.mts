import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';

import { z } from 'zod';

import { implementations } from '../build/bundle.mts';

const PACKAGES = [
  'core',
  'http',
  'orm',
  'postgres',
  'sqlite',
  'oracle',
  'bullmq',
  'cli',
  'redis',
  'mail',
  'storage',
  'mcp',
  'accounts',
  'admin',
];
const CORE = '@tessellation/core';
const REQUIRED_FILES = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'dist/index.js',
  'dist/index.d.ts',
];
const FORBIDDEN_FILES = /\.(spec|test)\.[jt]s$|\.tsbuildinfo$/;

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'package.json'));
const keep = process.argv.includes('--keep');

const work = mkdtempSync(join(tmpdir(), 'tessellation-packages-'));
const tarballDir = join(work, 'tarballs');
const consumer = join(work, 'consumer');
mkdirSync(tarballDir);
mkdirSync(consumer);

const problems: string[] = [];

const Dependencies = z.record(z.string(), z.string()).optional();

const Manifest = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
  publishConfig: z.object({ access: z.string().optional() }).optional(),
  repository: z.object({ url: z.string().optional() }).optional(),
  dependencies: Dependencies,
  optionalDependencies: Dependencies,
  peerDependencies: Dependencies,
  devDependencies: Dependencies,
  'nx-migrations': z
    .object({
      migrations: z.string().optional(),
      packageGroup: z.array(
        z.object({ package: z.string(), version: z.string() }),
      ),
    })
    .optional(),
});
type Manifest = z.infer<typeof Manifest>;

const Entries = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.unknown()),
});

const SourceMap = z.object({ sources: z.array(z.string()) });

function check(condition: boolean, problem: string): void {
  if (!condition) {
    problems.push(problem);
  }
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function step(title: string): void {
  console.log(`\n▸ ${title}`);
}

function pack(name: string): string {
  const before = new Set(readdirSync(tarballDir));
  run(
    'bun',
    ['pm', 'pack', '--quiet', '--destination', tarballDir],
    join(root, 'packages', name),
  );
  const created = readdirSync(tarballDir).filter((file) => !before.has(file));
  if (created.length !== 1) {
    throw new Error(`bun pm pack created ${created.length} files for ${name}.`);
  }
  return join(tarballDir, created[0]);
}

function readFromTarball(tarball: string, path: string): string {
  return run('tar', ['-xzOf', tarball, `package/${path}`], root);
}

function checkTarball(tarball: string): void {
  const files = new Set(
    run('tar', ['-tzf', tarball], root)
      .split('\n')
      .filter(Boolean)
      .map((entry) => entry.replace(/^package\//, '')),
  );
  const manifest = Manifest.parse(
    JSON.parse(readFromTarball(tarball, 'package.json')),
  );
  const label = `${manifest.name}@${manifest.version}`;

  checkFiles(label, files);
  checkSourceMaps(tarball, label, files);
  checkDependencies(label, manifest);
  checkMetadata(label, manifest);
  checkPackageGroup(label, manifest);
  checkMigrations(tarball, manifest, files);
  console.log(`  ${label}: ${files.size} files`);
}

function checkFiles(label: string, files: ReadonlySet<string>): void {
  for (const file of REQUIRED_FILES) {
    check(files.has(file), `${label}: ${file} is missing.`);
  }
  for (const file of files) {
    check(
      !FORBIDDEN_FILES.test(file),
      `${label}: ${file} should not be published.`,
    );
  }
}

function checkSourceMaps(
  tarball: string,
  label: string,
  files: ReadonlySet<string>,
): void {
  for (const file of files) {
    if (!file.endsWith('.d.ts.map')) {
      continue;
    }
    const map = SourceMap.parse(JSON.parse(readFromTarball(tarball, file)));
    for (const source of map.sources) {
      const target = posix.normalize(posix.join(posix.dirname(file), source));
      check(
        files.has(target),
        `${label}: ${file} points at ${target}, which is missing.`,
      );
    }
  }
}

function checkDependencies(label: string, manifest: Manifest): void {
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
  ] as const) {
    const ranges = manifest[field] ?? {};
    for (const [dependency, range] of Object.entries(ranges)) {
      check(
        !range.startsWith('workspace:'),
        `${label}: ${field}.${dependency} is ${range}.`,
      );
      if (dependency.startsWith('@tessellation/')) {
        check(
          range === manifest.version,
          `${label}: depends on ${dependency}@${range}; the packages are versioned together, so expected ${manifest.version}.`,
        );
      }
    }
  }
}

function checkMetadata(label: string, manifest: Manifest): void {
  check(
    manifest.license === 'MIT',
    `${label}: license is ${manifest.license}.`,
  );
  check(
    manifest.publishConfig?.access === 'public',
    `${label}: publishConfig.access must be "public" for a scoped package.`,
  );
  check(
    manifest.repository?.url ===
      'git+https://github.com/ethanelliott/tessellation.git',
    `${label}: repository.url must be the GitHub repository.`,
  );
}

function checkPackageGroup(label: string, manifest: Manifest): void {
  const isCore = manifest.name === CORE;
  const expected = isCore
    ? PACKAGES.map((name) => `@tessellation/${name}`).filter(
        (name) => name !== CORE,
      )
    : [CORE];
  const group = manifest['nx-migrations']?.packageGroup ?? [];
  const updated = new Set(
    group
      .filter(({ version }) => version === '*')
      .map(({ package: name }) => name),
  );
  for (const name of expected) {
    check(
      updated.has(name),
      `${label}: nx-migrations.packageGroup must list ${name} with version "*", so that nx migrate updates the packages together.`,
    );
  }
}

function checkMigrations(
  tarball: string,
  manifest: Manifest,
  files: ReadonlySet<string>,
): void {
  const label = `${manifest.name}@${manifest.version}`;
  const path = manifest['nx-migrations']?.migrations;
  if (path === undefined) {
    return;
  }
  const file = posix.normalize(path);
  if (!files.has(file)) {
    problems.push(`${label}: ${file} is missing.`);
    return;
  }
  const migrations: unknown = JSON.parse(readFromTarball(tarball, file));
  for (const implementation of implementations(migrations)) {
    check(
      files.has(posix.normalize(implementation)),
      `${label}: ${file} names ${implementation}, which is missing.`,
    );
  }
}

function installTarballs(tarballs: string[]): void {
  const { version: nodeTypes } = Manifest.parse(
    require('@types/node/package.json'),
  );
  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify(
      { name: 'consumer', private: true, type: 'module' },
      null,
      2,
    ),
  );
  install(`@types/node@${nodeTypes}`, ...tarballs);
}

function install(...packages: string[]): void {
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...packages],
    consumer,
  );
}

function installUwebsockets(): void {
  const { devDependencies } = Manifest.parse(
    JSON.parse(readFileSync(join(root, 'packages/http/package.json'), 'utf8')),
  );
  install(`uWebSockets.js@${devDependencies?.['uWebSockets.js']}`);
}

function runApplication(transport: 'node' | 'uws'): void {
  const output = run(process.execPath, ['smoke.mts', transport], consumer);
  console.log(`  ${output.trim()}`);
}

function entryPoints(name: string): string[] {
  const { name: scoped, exports } = Entries.parse(
    JSON.parse(
      readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'),
    ),
  );
  return Object.keys(exports)
    .filter((path) => path !== './package.json')
    .map((path) => posix.join(scoped, path));
}

function writeEntryPoints(): void {
  const lines = PACKAGES.flatMap(entryPoints).map(
    (entry, index) => `export type * as entry${index} from '${entry}';`,
  );
  writeFileSync(join(consumer, 'entry-points.mts'), lines.join('\n'));
}

function typeCheck(): void {
  writeEntryPoints();
  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2024',
          lib: ['es2024', 'esnext.disposable'],
          types: ['node'],
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        files: ['smoke.mts', 'entry-points.mts'],
      },
      null,
      2,
    ),
  );
  execFileSync(
    process.execPath,
    [require.resolve('typescript/bin/tsc'), '-p', '.'],
    { cwd: consumer, stdio: 'inherit' },
  );
}

try {
  step('Packing');
  const tarballs = PACKAGES.map(pack);

  step('Checking the tarballs');
  tarballs.forEach(checkTarball);

  step('Installing the tarballs with npm');
  installTarballs(tarballs);

  copyFileSync(
    join(import.meta.dirname, 'smoke.mts'),
    join(consumer, 'smoke.mts'),
  );

  step('Type-checking a consumer against the published declarations');
  typeCheck();

  step('Running an application from the installed packages');
  runApplication('node');

  step('Running it again with uWebSockets.js, which it adds for itself');
  installUwebsockets();
  typeCheck();
  runApplication('uws');
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
} finally {
  if (keep) {
    console.log(`\nKept ${work}`);
  } else {
    rmSync(work, { recursive: true, force: true });
  }
}

if (problems.length > 0) {
  console.error(`\n✗ ${problems.length} problem(s):`);
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  process.exit(1);
}
console.log('\n✓ The packages are ready to publish.');
