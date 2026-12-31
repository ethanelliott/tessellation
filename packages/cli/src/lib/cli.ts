import { spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import { parseArgs } from 'node:util';

import { database, isDialect } from './database.js';
import { dev, runInApplication } from './dev.js';
import { doctor } from './doctor/doctor.js';
import { runGenerate } from './generate/command.js';
import { type DatabaseChoice, scaffold } from './scaffold.js';
import { runnerOf } from './templates/application.js';
import { UsageError } from './usage-error.js';
import { CLI_VERSION } from './version.js';

const USAGE = `Usage: tessellation new <directory> [--database sqlite|postgres|oracle|none] [--accounts] [--admin] [--jobs] [--name <name>] [--no-install]
       tessellation dev [<entry>] [--profile <profile>] [--typecheck] [-- <node options>]
       tessellation run [--entry <entry>] [--profile <profile>] <command> [<arguments>]
       tessellation db generate|check|migrate|status|rollback|index [--dialect <database>] [--profile <profile>] [<options>]
       tessellation doctor [<entry>] [--profile <profile>] [--connect]
       tessellation generate resource|table <plural> <field>[:<type>][?]... [--singular <name>] [--no-migration]
       tessellation generate routes <plural> [--singular <name>]

new  creates an application: routes, tests, config for dev and prod, and a
     database with its first migration (sqlite by default, needing nothing
     installed), a Dockerfile and a CI workflow for GitHub. --accounts lets
     people sign up and sign in, --admin adds a site to change the tables,
     with accounts, and --jobs adds work in the background. It installs the
     dependencies with the package manager that ran it, unless --no-install.
dev  runs the application (src/main.ts by default) with node --watch,
     restarting it when src/, config/ or migrations/ changes. It loads .env
     and selects the dev config profile unless TESSELLATION_PROFILES is set.
     --typecheck also runs tsc --watch.
run  runs a command the application adds with provideCommand(). Without one
     it lists them. It loads .env and selects the profile as dev does.
db   changes the database with its migrations: generate <name> writes one from
     the tables in src/schema.ts, check fails when one is missing, and migrate,
     status and rollback work on the database of the config files. It loads .env
     and selects the profile as dev does. db help lists every option.
doctor  looks for mistakes to fix before going to production, in the project,
     its configuration and its routes, without starting the application. It
     selects the prod config profile unless TESSELLATION_PROFILES is set.
     --connect also looks in the databases for migrations to apply.
generate  adds a table with its migration, a group of routes with a test, or
     both as a resource, and registers them in src/app.ts. A field is text,
     integer, number, decimal, boolean, date, timestamp or uuid, or one of
     several values: status:open,done. A field with ? may be null.
`;

const DATABASES: readonly DatabaseChoice[] = [
  'sqlite',
  'postgres',
  'oracle',
  'none',
];
const RUN_OPTIONS = {
  entry: { type: 'string' },
  profile: { type: 'string' },
} as const;
const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'];

function isDatabase(value: string): value is DatabaseChoice {
  return DATABASES.some((database) => database === value);
}

export function packageManager(userAgent: string | undefined): string {
  const name = userAgent?.split('/')[0] ?? '';
  return PACKAGE_MANAGERS.includes(name) ? name : 'npm';
}

function install(directory: string, manager: string): boolean {
  const result = spawnSync(manager, ['install'], {
    cwd: directory,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return result.status === 0;
}

function runNew(args: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    allowNegative: true,
    options: {
      database: { type: 'string', default: 'sqlite' },
      name: { type: 'string' },
      accounts: { type: 'boolean' },
      admin: { type: 'boolean', default: false },
      jobs: { type: 'boolean', default: false },
      install: { type: 'boolean', default: true },
    },
  });
  const directory = positionals.at(0);
  if (directory === undefined || positionals.length > 1) {
    throw new UsageError('new takes one directory.');
  }
  if (!isDatabase(values.database)) {
    throw new UsageError(`--database must be one of ${DATABASES.join(', ')}.`);
  }
  const manager = packageManager(process.env['npm_config_user_agent']);
  scaffold({
    directory,
    database: values.database,
    packageManager: manager,
    admin: values.admin,
    jobs: values.jobs,
    ...(values.accounts === undefined ? {} : { accounts: values.accounts }),
    ...(values.name === undefined ? {} : { name: values.name }),
  });
  const installed = values.install && install(directory, manager);
  const steps = [
    `cd ${relative(process.cwd(), directory)}`,
    ...(installed ? [] : [`${manager} install`]),
    `${runnerOf(manager)} dev`,
  ];
  process.stdout.write(
    `\nCreated ${directory} with ${values.database === 'none' ? 'no database' : values.database}. Next:\n\n${steps.map((step) => `  ${step}\n`).join('')}\n`,
  );
  return values.install && !installed ? 1 : 0;
}

function runDev(args: readonly string[]): Promise<number> {
  const split = args.indexOf('--');
  const own = split === -1 ? args : args.slice(0, split);
  const nodeArgs = split === -1 ? [] : args.slice(split + 1);
  const { values, positionals } = parseArgs({
    args: [...own],
    allowPositionals: true,
    options: {
      profile: { type: 'string' },
      typecheck: { type: 'boolean', default: false },
    },
  });
  if (positionals.length > 1) {
    throw new UsageError('dev takes at most one entry file.');
  }
  const entry = positionals.at(0);
  return dev({
    typecheck: values.typecheck,
    nodeArgs,
    ...(entry === undefined ? {} : { entry }),
    ...(values.profile === undefined ? {} : { profile: values.profile }),
  });
}

function runRun(args: readonly string[]): Promise<number> {
  const { tokens } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: false,
    tokens: true,
    options: RUN_OPTIONS,
  });
  const command = tokens.find(({ kind }) => kind !== 'option')?.index;
  const { values } = parseArgs({
    args: args.slice(0, command),
    options: RUN_OPTIONS,
  });
  const given = command === undefined ? [] : args.slice(command);
  return runInApplication({
    args: given[0] === '--' ? given.slice(1) : given,
    ...(values.entry === undefined ? {} : { entry: values.entry }),
    ...(values.profile === undefined ? {} : { profile: values.profile }),
  });
}

const DB_OPTIONS = {
  dialect: { type: 'string' },
  profile: { type: 'string' },
} as const;

function runDb(args: readonly string[]): number {
  const { values, tokens } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: false,
    tokens: true,
    options: DB_OPTIONS,
  });
  const own = new Set(
    tokens.flatMap((token) =>
      token.kind === 'option' && token.name in DB_OPTIONS
        ? [
            token.index,
            ...(token.inlineValue === true ? [] : [token.index + 1]),
          ]
        : [],
    ),
  );
  const { dialect, profile } = values;
  if (
    dialect !== undefined &&
    !(typeof dialect === 'string' && isDialect(dialect))
  ) {
    throw new UsageError('--dialect must be sqlite, postgres or oracle.');
  }
  return database({
    args: args.filter((_, index) => !own.has(index)),
    ...(dialect === undefined ? {} : { dialect }),
    ...(typeof profile === 'string' ? { profile } : {}),
  });
}

function runDoctor(args: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      profile: { type: 'string' },
      connect: { type: 'boolean', default: false },
    },
  });
  if (positionals.length > 1) {
    throw new UsageError('doctor takes at most one entry file.');
  }
  const entry = positionals.at(0);
  return doctor({
    connect: values.connect,
    ...(entry === undefined ? {} : { entry }),
    ...(values.profile === undefined ? {} : { profile: values.profile }),
  });
}

function isParseError(error: Error): boolean {
  return (
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('ERR_PARSE_ARGS')
  );
}

async function dispatch(
  command: string | undefined,
  args: string[],
): Promise<number> {
  switch (command) {
    case 'new':
      return runNew(args);
    case 'dev':
      return runDev(args);
    case 'run':
      return runRun(args);
    case 'db':
      return runDb(args);
    case 'doctor':
      return runDoctor(args);
    case 'generate':
    case 'g':
      return runGenerate(args);
    case '--version':
    case '-v':
      process.stdout.write(`${CLI_VERSION}\n`);
      return 0;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return command === undefined ? 2 : 0;
    default:
      throw new UsageError(`Unknown command "${command}".`);
  }
}

/** Runs the `tessellation` command with `argv`, such as `['new', 'notes']`, and resolves to its exit code. */
export async function runCli(argv: readonly string[]): Promise<number> {
  const [command, ...args] = argv;
  try {
    return await dispatch(command, args);
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    process.stderr.write(`tessellation: ${error.message}\n`);
    if (error instanceof UsageError || isParseError(error)) {
      process.stderr.write(`\n${USAGE}`);
      return 2;
    }
    return 1;
  }
}
