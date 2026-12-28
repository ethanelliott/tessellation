import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCli } from '../index.js';
import { packageManager } from './cli.js';

function captured(): { out: () => string; err: () => string } {
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const text = (spy: typeof out): string =>
    spy.mock.calls.map(([chunk]) => String(chunk)).join('');
  return { out: () => text(out), err: () => text(err) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('runCli', () => {
  it('prints its version and usage', async () => {
    const output = captured();

    expect(await runCli(['--version'])).toBe(0);
    expect(await runCli(['help'])).toBe(0);
    expect(await runCli([])).toBe(2);

    expect(output.out()).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?\n/);
    expect(output.out()).toContain('Usage: tessellation new <directory>');
  });

  it('answers 2 with the usage for unknown commands and bad options', async () => {
    const output = captured();

    expect(await runCli(['deploy'])).toBe(2);
    expect(await runCli(['new'])).toBe(2);
    expect(await runCli(['new', 'x', '--database', 'mongo'])).toBe(2);
    expect(await runCli(['new', 'x', '--frobnicate'])).toBe(2);

    expect(output.err()).toContain('Unknown command "deploy"');
    expect(output.err()).toContain('--database must be one of');
  });

  it('says which database db is about when it cannot tell', async () => {
    const output = captured();
    const cwd = mkdtempSync(join(tmpdir(), 'tessellation-db-'));
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);

    expect(await runCli(['db', 'status'])).toBe(1);
    expect(output.err()).toContain('The application has no database: add');

    writeFileSync(
      join(cwd, 'package.json'),
      '{"dependencies":{"@tessellation/sqlite":"4","@tessellation/postgres":"4"}}',
    );
    expect(await runCli(['db', 'status'])).toBe(1);
    expect(output.err()).toContain(
      'The application has several databases: choose one with --dialect sqlite|postgres.',
    );
    expect(await runCli(['db', 'status', '--dialect', 'mongo'])).toBe(2);
    expect(await runCli(['db', 'status', '--dialect=sqlite'])).toBe(1);
    expect(output.err()).toContain(
      '@tessellation/sqlite is not installed here.',
    );
  });

  it('runs a command with source maps, so stack traces show the source', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'tessellation-run-'));
    writeFileSync(
      join(cwd, 'app.mjs'),
      'process.exitCode = process.sourceMapsEnabled ? 4 : 5;',
    );
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);

    expect(await runCli(['run', '--entry', 'app.mjs'])).toBe(4);
  });

  it('runs a command of the application, with .env and the dev profile', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'tessellation-run-'));
    writeFileSync(join(cwd, '.env'), 'GREETING=hi');
    writeFileSync(
      join(cwd, 'app.mjs'),
      `import { writeFileSync } from 'node:fs';
       writeFileSync('ran.json', JSON.stringify([
         ...process.argv.slice(2),
         process.env.GREETING,
         process.env.TESSELLATION_PROFILES,
       ]));
       process.exitCode = 3;`,
    );
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    vi.stubEnv('TESSELLATION_PROFILES', undefined);
    const ran = (): unknown =>
      JSON.parse(readFileSync(join(cwd, 'ran.json'), 'utf8'));
    const entry = ['--entry', 'app.mjs'];

    expect(
      await runCli(['run', ...entry, 'seed', '--entry', 'x', '--', 'a']),
    ).toBe(3);
    expect(ran()).toEqual([
      'run',
      'seed',
      '--entry',
      'x',
      '--',
      'a',
      'hi',
      'dev',
    ]);
    await runCli(['run', ...entry, '--profile=test']);
    expect(ran()).toEqual(['run', 'hi', 'test']);
    await runCli(['run', ...entry, '--', '--help']);
    expect(ran()).toEqual(['run', '--help', 'hi', 'dev']);

    const output = captured();
    expect(await runCli(['run', 'seed'])).toBe(1);
    expect(output.err()).toContain('src/main.ts does not exist');
    expect(await runCli(['run', '--entyr', 'x', 'seed'])).toBe(2);
  });

  it('creates an application without installing it', async () => {
    vi.stubEnv('npm_config_user_agent', 'npm/11.0.0 node/v26.0.0');
    const output = captured();
    const directory = join(mkdtempSync(join(tmpdir(), 'tessellation-')), 'api');

    expect(
      await runCli(['new', directory, '--database', 'none', '--no-install']),
    ).toBe(0);

    expect(readdirSync(directory)).toContain('package.json');
    expect(output.out()).toContain('npm install');
    expect(output.out()).toContain('npm run dev');
  });

  it('answers 1 when the directory is not empty', async () => {
    const output = captured();

    expect(await runCli(['new', tmpdir(), '--no-install'])).toBe(1);
    expect(output.err()).toContain('is not empty');
  });
});

describe('packageManager', () => {
  it('reads the package manager that ran the command', () => {
    expect(packageManager('pnpm/10.2.0 npm/? node/v26.0.0 linux x64')).toBe(
      'pnpm',
    );
    expect(packageManager('bun/1.3.0 npm/? node/v26.0.0')).toBe('bun');
    expect(packageManager('deno/2.0')).toBe('npm');
    expect(packageManager(undefined)).toBe('npm');
  });
});
