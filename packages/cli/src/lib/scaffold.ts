import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import {
  APPLICATION_YAML,
  DATABASE_README,
  DEV_YAML,
  GITIGNORE,
  MAIN,
  POSTGRES_CONFIG,
  PROD_YAML,
  README,
  SQLITE_CONFIG,
  TSCONFIG,
} from './templates/project.js';
import {
  HELLO_APP,
  HELLO_ROUTES,
  HELLO_SPEC,
  NOTES_APP,
  NOTES_ROUTES,
  NOTES_SCHEMA,
  NOTES_SPEC,
  POSTGRES_MIGRATION,
  POSTGRES_SPEC_DATABASE,
  POSTGRES_SPEC_SKIP,
  SQLITE_MIGRATION,
  SQLITE_SPEC_DATABASE,
} from './templates/source.js';
import { CLI_VERSION } from './version.js';

/** The database a new application starts with. */
export type DatabaseChoice = 'sqlite' | 'postgres' | 'none';

/** What `scaffold()` creates. */
export interface ScaffoldOptions {
  /** The directory to create the application in. It must be missing or empty. */
  directory: string;
  /** The package name. Defaults to the directory's name. */
  name?: string;
  /** Defaults to `sqlite`, which needs nothing installed. */
  database?: DatabaseChoice;
  /** The package manager the README's commands use. Defaults to `npm`. */
  packageManager?: string;
}

type Files = Record<string, string>;

const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const TOOL_VERSIONS = {
  zod: '^4.6.7',
  typescript: '~6.0.3',
  vitest: '~5.0.1',
  '@types/node': '^26.6.11',
};

function fill(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(
    /__([A-Z_]+)__/g,
    (match, key: string) => values[key] ?? match,
  );
}

function packageJson(name: string, database: DatabaseChoice): string {
  const tessellation = `^${CLI_VERSION}`;
  const dependencies: Record<string, string> = {
    '@tessellation/core': tessellation,
    '@tessellation/http': tessellation,
  };
  if (database !== 'none') {
    dependencies['@tessellation/orm'] = tessellation;
    dependencies[`@tessellation/${database}`] = tessellation;
  }
  dependencies['zod'] = TOOL_VERSIONS.zod;
  const manifest = {
    name,
    private: true,
    type: 'module',
    scripts: {
      dev: 'tessellation dev',
      start: 'node src/main.ts',
      test: 'vitest run',
      typecheck: 'tsc',
    },
    dependencies,
    devDependencies: {
      '@tessellation/cli': tessellation,
      '@types/node': TOOL_VERSIONS['@types/node'],
      typescript: TOOL_VERSIONS.typescript,
      vitest: TOOL_VERSIONS.vitest,
    },
    engines: { node: '>=26' },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function sourceFiles(dialect: 'sqlite' | 'postgres'): Files {
  const postgres = dialect === 'postgres';
  const values = {
    DIALECT: dialect,
    SPEC_DATABASE: postgres ? POSTGRES_SPEC_DATABASE : SQLITE_SPEC_DATABASE,
    SPEC_SKIP: postgres ? POSTGRES_SPEC_SKIP : '',
  };
  return {
    'src/app.ts': fill(NOTES_APP, values),
    'src/schema.ts': NOTES_SCHEMA,
    'src/note-routes.ts': fill(NOTES_ROUTES, values),
    'src/app.spec.ts': fill(NOTES_SPEC, values),
    'migrations/0001_create_notes.ts': fill(
      postgres ? POSTGRES_MIGRATION : SQLITE_MIGRATION,
      values,
    ),
  };
}

const HELLO_FILES: Files = {
  'src/app.ts': HELLO_APP,
  'src/hello-routes.ts': HELLO_ROUTES,
  'src/app.spec.ts': HELLO_SPEC,
};

function databaseConfig(database: DatabaseChoice): string {
  if (database === 'none') {
    return '';
  }
  return database === 'sqlite' ? SQLITE_CONFIG : POSTGRES_CONFIG;
}

function projectFiles(
  name: string,
  database: DatabaseChoice,
  packageManager: string,
): Files {
  const values = {
    NAME: name,
    DIALECT: database,
    RUN: packageManager === 'npm' ? 'npm run' : packageManager,
    EXEC: packageManager === 'npm' ? 'npx' : `${packageManager} exec`,
  };
  const readme = {
    ...values,
    DATABASE_README: database === 'none' ? '' : fill(DATABASE_README, values),
  };
  return {
    'package.json': packageJson(name, database),
    'tsconfig.json': TSCONFIG,
    '.gitignore': GITIGNORE,
    'README.md': fill(README, readme),
    'config/application.yaml': fill(APPLICATION_YAML, {
      ...values,
      DATABASE_CONFIG: fill(databaseConfig(database), values),
    }),
    'config/application-dev.yaml': DEV_YAML,
    'config/application-prod.yaml': PROD_YAML,
    'src/main.ts': MAIN,
    ...(database === 'none' ? HELLO_FILES : sourceFiles(database)),
  };
}

function checkTarget(directory: string): void {
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error(`${directory} is not empty.`);
  }
}

/**
 * Creates a new application in `directory`: an HTTP API with a health
 * server, config files for development and production, tests, and a database
 * with its first migration unless `database` is `none`. It installs nothing.
 * Returns the files written, relative to the directory.
 *
 * ```ts
 * scaffold({ directory: 'notes', database: 'postgres' });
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
  const files = projectFiles(
    name,
    options.database ?? 'sqlite',
    options.packageManager ?? 'npm',
  );
  for (const [path, content] of Object.entries(files)) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return Object.keys(files);
}
