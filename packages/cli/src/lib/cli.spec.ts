import { mkdtempSync, readdirSync } from 'node:fs';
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

    expect(output.out()).toMatch(/^\d+\.\d+\.\d+\n/);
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
