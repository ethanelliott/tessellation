import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { envFile, withProfile } from './dev.js';
import type { Dialect } from './templates/dialects.js';

const DIALECTS: readonly Dialect[] = ['sqlite', 'postgres', 'oracle'];

/** How `tessellation db` changes and checks the database's migrations. */
export interface DatabaseOptions {
  /** The command and its arguments: `['generate', 'add_tags']`. */
  args: readonly string[];
  /** Which database package to use, when the application has several. */
  dialect?: Dialect;
  /** Config profiles, when `TESSELLATION_PROFILES` is not set. Defaults to `dev`. */
  profile?: string;
  /** The application's directory. Defaults to the working directory. */
  cwd?: string;
}

/**
 * Runs the migration command of the application's database package. It loads
 * `.env` when there is one and selects the `dev` config profile unless
 * `TESSELLATION_PROFILES` is set. Returns the command's exit code.
 *
 * ```ts
 * database({ args: ['generate', 'add_tags'] });
 * ```
 */
export function database(options: DatabaseOptions): number {
  const cwd = options.cwd ?? process.cwd();
  const dialect = options.dialect ?? installedDialect(cwd);
  const program = programOf(cwd, dialect);
  if (program === undefined) {
    throw new Error(`@tessellation/${dialect} is not installed here.`);
  }
  const { status } = spawnSync(
    process.execPath,
    [...envFile(cwd), program, ...options.args],
    {
      cwd,
      env: {
        ...withProfile(process.env, options.profile),
        TESSELLATION_PROGRAM: 'tessellation db',
      },
      stdio: 'inherit',
    },
  );
  return status ?? 1;
}

export function databaseDependency(cwd: string): Dialect | undefined {
  return databaseDependencies(cwd).at(0);
}

function databaseDependencies(cwd: string): Dialect[] {
  const manifest = join(cwd, 'package.json');
  if (!existsSync(manifest)) {
    return [];
  }
  const text = readFileSync(manifest, 'utf8');
  return DIALECTS.filter((name) => text.includes(`"@tessellation/${name}"`));
}

function installedDialect(cwd: string): Dialect {
  const declared = databaseDependencies(cwd);
  const found =
    declared.length > 0
      ? declared
      : DIALECTS.filter((name) => programOf(cwd, name) !== undefined);
  const [only, ...others] = found;
  if (others.length > 0) {
    throw new Error(
      `The application has several databases: choose one with --dialect ${found.join('|')}.`,
    );
  }
  if (found.length === 0) {
    throw new Error(
      'The application has no database: add @tessellation/sqlite, @tessellation/postgres or @tessellation/oracle.',
    );
  }
  return only;
}

function programOf(cwd: string, dialect: Dialect): string | undefined {
  try {
    const manifest = createRequire(join(cwd, 'package.json')).resolve(
      `@tessellation/${dialect}/package.json`,
    );
    return join(dirname(manifest), `dist/bin/tessellation-${dialect}.js`);
    // eslint-disable-next-line tessellation/require-error-cause -- the package is not installed here, which the caller explains.
  } catch {
    return undefined;
  }
}

export function isInstalled(cwd: string, dialect: Dialect): boolean {
  return programOf(cwd, dialect) !== undefined;
}

export function isDialect(value: string): value is Dialect {
  return DIALECTS.some((dialect) => dialect === value);
}
