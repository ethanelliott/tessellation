import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { nodeCommand } from './dev.js';

const BIN = resolve(import.meta.dirname, '../../dist/bin/tessellation.js');

function project(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'tessellation-dev-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(directory, path, '..'), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  return directory;
}

describe('nodeCommand', () => {
  it('watches the directories that exist, and selects the dev profile', () => {
    const cwd = project({ 'src/main.ts': '', 'config/application.yaml': '' });

    expect(nodeCommand({ cwd, nodeArgs: ['--inspect'] }, {})).toEqual({
      args: [
        '--watch',
        '--enable-source-maps',
        '--watch-path=src',
        '--watch-path=config',
        '--inspect',
        'src/main.ts',
      ],
      env: { TESSELLATION_PROFILES: 'dev' },
    });
  });

  it('loads .env when there is one, and keeps profiles already set', () => {
    const cwd = project({ '.env': 'A=1', 'server.ts': '' });

    const command = nodeCommand(
      { cwd, entry: 'server.ts', profile: 'local' },
      { TESSELLATION_PROFILES: 'staging' },
    );

    expect(command.args).toEqual([
      '--watch',
      '--enable-source-maps',
      '--env-file=.env',
      'server.ts',
    ]);
    expect(command.env['TESSELLATION_PROFILES']).toBe('staging');
  });
});

describe('tessellation dev', () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    child?.kill('SIGKILL');
  });

  function waitFor(output: () => string, pattern: RegExp): Promise<void> {
    return new Promise((done, fail) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (pattern.test(output())) {
          clearInterval(poll);
          done();
        } else if (Date.now() - started > 20_000) {
          clearInterval(poll);
          fail(new Error(`Timed out waiting for ${pattern}:\n${output()}`));
        }
      }, 50);
    });
  }

  it('restarts the application on change and stops it on SIGTERM', async () => {
    const main = `console.log('started', process.env.TESSELLATION_PROFILES, process.env.GREETING);\nsetInterval(() => undefined, 1000);\n`;
    const cwd = project({ 'src/main.ts': main, '.env': 'GREETING=hi' });
    let output = '';
    child = spawn(process.execPath, [BIN, 'dev'], {
      cwd,
      env: { ...process.env, TESSELLATION_PROFILES: undefined },
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    const exited = new Promise<number | null>((done) => {
      child?.once('exit', (code) => {
        done(code);
      });
    });

    await waitFor(() => output, /started dev hi/);
    writeFileSync(join(cwd, 'src/main.ts'), main.replace('started', 'again'));
    await waitFor(() => output, /again dev hi/);
    child.kill('SIGTERM');

    expect(await exited).toBe(0);
  });

  it('fails when the entry does not exist', async () => {
    const cwd = project({});
    child = spawn(process.execPath, [BIN, 'dev'], { cwd });

    const code = await new Promise<number | null>((done) => {
      child?.once('exit', done);
    });

    expect(code).toBe(1);
  });
});
