import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const WORKSPACE = resolve(import.meta.dirname, '../../../..');
const DIRECTORY = resolve(import.meta.dirname, '../../out-tsc/getting-started');
const PACKAGES = ['core', 'http', 'orm', 'sqlite'];

const guide = readFileSync(join(WORKSPACE, 'docs/getting-started.md'), 'utf8');

function blocks(language: string): string[] {
  return [
    ...guide.matchAll(new RegExp(`\`\`\`${language}\\n(.*?)\`\`\``, 'gs')),
  ].map(([, code]) => code);
}

function codeOf(marker: string): string {
  const found = blocks('ts').findLast((code) => code.includes(marker));
  if (found === undefined) {
    throw new Error(`The guide has no code with ${marker}.`);
  }
  return found;
}

function write(path: string, content: string): void {
  const file = join(DIRECTORY, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function run(program: string, args: string[]): string {
  return execFileSync(process.execPath, [join(WORKSPACE, program), ...args], {
    cwd: DIRECTORY,
    encoding: 'utf8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  });
}

beforeAll(() => {
  rmSync(DIRECTORY, { recursive: true, force: true });
  const [manifest, tsconfig] = blocks('json');
  const dependencies = Object.fromEntries(
    PACKAGES.map((name) => [`@tessellation/${name}`, '*']),
  );
  write(
    'package.json',
    JSON.stringify({ ...(JSON.parse(manifest) as object), dependencies }),
  );
  write('tsconfig.json', tsconfig);
  write('config/application.yaml', blocks('yaml')[0]);
  write('src/main.ts', codeOf('bootstrapApplication(app)'));
  write('src/app.ts', codeOf('defineApplication('));
  write('src/config.ts', codeOf('defineConfig('));
  write('src/schema.ts', codeOf("table('notes'"));
  write('src/note-store.ts', codeOf('class NoteStore'));
  write('src/note-routes.ts', codeOf("routes('/notes'"));
  write('src/app.spec.ts', codeOf('createTestApplication('));
  const scope = join(DIRECTORY, 'node_modules/@tessellation');
  mkdirSync(scope, { recursive: true });
  for (const name of PACKAGES) {
    symlinkSync(join(WORKSPACE, 'packages', name), join(scope, name));
  }
});

afterAll(() => {
  rmSync(DIRECTORY, { recursive: true, force: true });
});

describe('the getting started guide', () => {
  it('has the migration that its command writes', () => {
    run('packages/cli/dist/bin/tessellation.js', [
      'db',
      'generate',
      'create_notes',
    ]);

    expect(
      readFileSync(join(DIRECTORY, 'migrations/0001_create_notes.ts'), 'utf8'),
    ).toBe(codeOf('// Generated from the table definitions.'));
  });

  it('has code that type-checks and passes its tests', () => {
    run('node_modules/typescript/bin/tsc', []);

    expect(run('node_modules/vitest/vitest.mjs', ['run'])).toMatch(
      /Tests\s+2 passed/,
    );
  });
});
