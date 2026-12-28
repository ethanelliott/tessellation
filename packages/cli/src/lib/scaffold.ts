import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { type Application, applicationFiles } from './templates/application.js';
import { UsageError } from './usage-error.js';
import { CLI_VERSION } from './version.js';

/** The database a new application starts with. */
export type DatabaseChoice = 'sqlite' | 'postgres' | 'oracle' | 'none';

/** What `scaffold()` creates. */
export interface ScaffoldOptions {
  /** The directory to create the application in. It must be missing or empty. */
  directory: string;
  /** The package name. Defaults to the directory's name. */
  name?: string;
  /** Defaults to `sqlite`, which needs nothing installed. */
  database?: DatabaseChoice;
  /** Users who sign up, sign in and reset their password, with pages for it. Each has notes of their own. Needs a database. */
  accounts?: boolean;
  /** An admin site for the tables, at `/admin`. Turns `accounts` on. */
  admin?: boolean;
  /** Job queues and a scheduled job. Needs a database. */
  jobs?: boolean;
  /** The package manager that the README, the Dockerfile and the CI workflow use. Defaults to `npm`. */
  packageManager?: string;
}

const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const TOOL_VERSIONS = {
  zod: '^4.6.7',
  typescript: '~6.0.3',
  vite: '^8.4.0',
  vitest: '~5.0.1',
  '@types/node': '^26.6.11',
  'uWebSockets.js':
    'https://codeload.github.com/uNetworking/uWebSockets.js/tar.gz/c452ac24524cac8eedc6c08b3025038c6e349712',
};

function packageJson({ name, dialect, accounts, admin }: Application): string {
  const packages = [
    ...(accounts ? ['accounts'] : []),
    ...(admin ? ['admin'] : []),
    'core',
    'http',
    ...(accounts ? ['mail'] : []),
    ...(dialect === undefined ? [] : ['orm', dialect]),
  ];
  const tessellation = `^${CLI_VERSION}`;
  const manifest = {
    name,
    private: true,
    type: 'module',
    scripts: {
      dev: 'tessellation dev',
      start: 'node --enable-source-maps src/main.ts',
      test: 'vitest run',
      typecheck: 'tsc',
    },
    dependencies: {
      ...Object.fromEntries(
        packages.map((entry) => [`@tessellation/${entry}`, tessellation]),
      ),
      'uWebSockets.js': TOOL_VERSIONS['uWebSockets.js'],
      zod: TOOL_VERSIONS.zod,
    },
    devDependencies: {
      '@tessellation/cli': tessellation,
      '@types/node': TOOL_VERSIONS['@types/node'],
      typescript: TOOL_VERSIONS.typescript,
      vite: TOOL_VERSIONS.vite,
      vitest: TOOL_VERSIONS.vitest,
    },
    engines: { node: '>=26' },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function applicationOf(options: ScaffoldOptions, name: string): Application {
  const {
    database = 'sqlite',
    admin = false,
    accounts = admin,
    jobs = false,
  } = options;
  if (admin && !accounts) {
    throw new UsageError('The admin site needs accounts, to sign in to it.');
  }
  if (database === 'none' && (accounts || jobs)) {
    throw new UsageError(
      `${accounts ? 'Accounts need' : 'Jobs need'} a database.`,
    );
  }
  return {
    name,
    dialect: database === 'none' ? undefined : database,
    accounts,
    admin,
    jobs,
    packageManager: options.packageManager ?? 'npm',
  };
}

function checkTarget(directory: string): void {
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error(`${directory} is not empty.`);
  }
}

/**
 * Creates a new application in `directory`: an HTTP API with a health
 * server, config files for development and production, tests, a Dockerfile,
 * a CI workflow for GitHub, and a database with its first migration unless
 * `database` is `none`. It installs nothing.
 * Returns the files written, relative to the directory.
 *
 * ```ts
 * scaffold({ directory: 'notes', database: 'postgres', admin: true });
 * ```
 */
export function scaffold(options: ScaffoldOptions): string[] {
  const directory = resolve(options.directory);
  const name = options.name ?? basename(directory);
  if (!PACKAGE_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a valid package name: use lowercase letters, digits, "-", "." and "_".`,
    );
  }
  checkTarget(directory);
  const application = applicationOf(options, name);
  const files = {
    'package.json': packageJson(application),
    ...applicationFiles(application),
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return Object.keys(files);
}
