import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { examineProject, nodeFindings } from './project-checks.js';

const BIN = resolve(import.meta.dirname, '../../../dist/bin/tessellation.js');

const MAIN = `
  console.log(JSON.stringify({
    args: process.argv.slice(2),
    profiles: process.env.TESSELLATION_PROFILES,
    secret: process.env.SECRET,
  }));
  process.exitCode = Number(process.env.CODE ?? 0);
`;

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'tessellation-doctor-'));
  manifest({});
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(join(project, path, '..'), { recursive: true });
  writeFileSync(join(project, path), content);
}

function manifest(fields: Record<string, unknown>): void {
  write('package.json', JSON.stringify(fields));
}

function install(directory: string, name: string, version: string): void {
  write(
    `${directory}/@tessellation/${name}/package.json`,
    JSON.stringify({ name: `@tessellation/${name}`, version }),
  );
}

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: project, stdio: 'ignore' });
}

function messages(): string[] {
  return examineProject(project).map(
    ({ level, message }) => `${level}: ${message}`,
  );
}

describe('the checks of a project', () => {
  it('finds nothing in a sound project', () => {
    manifest({
      scripts: { start: 'node --enable-source-maps src/main.ts' },
      dependencies: { '@tessellation/core': '^3.0.0', zod: '^4.0.0' },
      devDependencies: { '@tessellation/cli': '^3.0.0' },
    });
    install('node_modules', 'core', '3.0.0');
    install('node_modules', 'cli', '3.0.0');
    git('init');
    write('.gitignore', '.env\n');
    write('.env', 'A=1');
    write('.env.example', 'A=');
    git('add', '.');
    expect(messages()).toEqual([]);
  });

  it('needs a project', () => {
    rmSync(join(project, 'package.json'));
    expect(messages()).toEqual([
      `problem: There is no package.json in ${project}.`,
    ]);
  });

  it('refuses versions that do not belong together', () => {
    manifest({
      dependencies: {
        '@tessellation/core': '*',
        '@tessellation/http': '*',
        '@tessellation/mail': '*',
      },
    });
    install('node_modules', 'core', '3.1.0');
    install('node_modules', 'http', '3.0.0');
    install('node_modules/@tessellation/http/node_modules', 'core', '3.0.0');
    expect(messages()).toEqual([
      'problem: Not installed: @tessellation/mail.',
      'problem: The Tessellation packages have different versions: @tessellation/core 3.1.0, @tessellation/http 3.0.0.',
      expect.stringContaining(
        'problem: There are 2 copies of @tessellation/core',
      ),
    ]);
  });

  it('protects .env', () => {
    git('init');
    write('.env', 'A=1');
    expect(messages()).toEqual([
      'advice: Git does not ignore .env, so it is easily committed.',
    ]);
    write('.env.production', 'A=1');
    git('add', '.');
    expect(messages()).toEqual([
      'problem: Anyone with the repository can read .env, .env.production.',
    ]);
  });

  it('advises source maps, and refuses an old Node.js', () => {
    manifest({ scripts: { start: 'node src/main.ts' } });
    expect(messages()).toEqual([expect.stringContaining('advice: Stack')]);
    expect(nodeFindings('24.1.0')).toHaveLength(1);
    expect(nodeFindings('26.0.0')).toEqual([]);
  });
});

describe('tessellation doctor', () => {
  function doctor(
    args: string[],
    env: Record<string, string> = {},
  ): ReturnType<typeof spawnSync> {
    return spawnSync(process.execPath, [BIN, 'doctor', ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, TESSELLATION_PROFILES: undefined, ...env },
    });
  }

  it('examines the application with the prod profile and .env', () => {
    write('src/main.ts', MAIN);
    write('.env', 'SECRET=x');
    const { status, stdout } = doctor(['--connect']);
    expect(stdout).toContain('The project:');
    expect(stdout).toContain(
      '{"args":["run","doctor","--connect"],"profiles":"prod","secret":"x"}',
    );
    expect(status).toBe(0);
  });

  it('takes another profile and entry', () => {
    write('server.ts', MAIN);
    const { stdout } = doctor(['server.ts', '--profile', 'staging'], {
      TESSELLATION_PROFILES: 'dev',
    });
    expect(stdout).toContain('"profiles":"staging"');
    expect(
      doctor(['server.ts'], { TESSELLATION_PROFILES: 'dev' }).stdout,
    ).toContain('"profiles":"dev"');
  });

  it('fails when the project or the application has a problem', () => {
    write('src/main.ts', MAIN);
    expect(doctor([], { CODE: '1' }).status).toBe(1);
    manifest({ dependencies: { '@tessellation/core': '*' } });
    expect(doctor([]).status).toBe(1);
  });
});
