import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  indexDifferences,
  updateMigrationsIndex,
  writeMigrationsIndex,
} from '../migrations/migrations-index.js';
import type { Migrator } from '../migrations/migrator.js';
import type { AnyTable } from '../table.js';
import { describeChange } from './diff.js';
import { type ExistingDatabase, writeBaseline } from './existing.js';
import {
  generateMigration,
  schemaChanges,
  type SchemaDialect,
} from './generate.js';
import { type DatabaseSchema, tablesIn } from './schema.js';
import { withCauses } from './with-causes.js';

export interface CommandOptions {
  /** The command's name, for usage and messages. */
  readonly program: string;
  readonly dialect: SchemaDialect;
  /** The config section read without `--config`, such as `postgres`. */
  readonly section: string;
  /** The migrations directory a config section sets, from the application's config files. */
  readonly configuredMigrations: (section: string) => string | undefined;
  /** The schema the migrations in `directory` produce, built in a scratch database. */
  readonly current: (
    directory: string,
    url: string | undefined,
  ) => Promise<DatabaseSchema>;
  /** Reads tables that something else made, for `generate --baseline`. */
  readonly existing?: ExistingDatabase;
  /** Runs `use` with a migrator for `database`, or else the database its config section names. */
  readonly withMigrator: <T>(
    section: string,
    database: string | undefined,
    use: (migrator: Migrator) => Promise<T>,
  ) => Promise<T>;
}

export interface CommandOutput {
  readonly out: (line: string) => void;
  readonly error: (line: string) => void;
}

const SCHEMA = 'src/schema.ts';

interface Arguments {
  readonly command: string | undefined;
  readonly name: string | undefined;
  readonly schema: string;
  readonly migrations: string | undefined;
  readonly section: string;
  readonly url: string | undefined;
  readonly database: string | undefined;
  readonly steps: number;
  readonly baseline: boolean;
}

function usage({ program, section, existing }: CommandOptions): string {
  return [
    `Usage: ${program} generate <name> [--schema <module>] [--url <url>]`,
    ...(existing === undefined
      ? []
      : [
          `       ${program} generate <name> [--schema <module>] --baseline --url <url>`,
        ]),
    `       ${program} check [--schema <module>] [--url <url>]`,
    `       ${program} index`,
    `       ${program} migrate [--database <database>]`,
    `       ${program} status [--database <database>]`,
    `       ${program} rollback [--database <database>] [--steps <n>]`,
    '',
    `The tables are those that ${SCHEMA} exports; --schema names another module.`,
    '',
    'generate  writes a migration from the migrations so far to the tables the module exports',
    ...(existing === undefined
      ? []
      : [
          '          with --baseline, the first one, from the tables as they are at --url',
        ]),
    'check     exits 1 when the migrations do not produce the tables the module exports',
    'index     writes index.ts in the migrations directory, which exports all of them',
    '          for a program that is compiled; generate then keeps it up to date',
    'migrate   applies the pending migrations to the database',
    'status    lists each migration and whether it is applied',
    'rollback  runs the down steps of the last migrations applied to the database',
    '',
    `The migrations directory and the database come from the "${section}" section`,
    "of the application's config files; --config <section> names another one.",
    '--migrations <directory> and --database <database> override them.',
    '--url names a scratch database for generate and check.',
  ].join('\n');
}

function parse(
  argv: readonly string[],
  options: CommandOptions,
): Arguments | undefined {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      schema: { type: 'string' },
      migrations: { type: 'string' },
      config: { type: 'string' },
      url: { type: 'string' },
      database: { type: 'string' },
      steps: { type: 'string', default: '1' },
      baseline: { type: 'boolean', default: false },
    },
  });
  const [command, name] = positionals;
  const steps = Number(values.steps);
  if (!Number.isInteger(steps) || steps < 1) {
    return undefined;
  }
  return {
    command,
    name,
    schema: values.schema ?? SCHEMA,
    migrations: values.migrations,
    section: values.config ?? options.section,
    url: values.url,
    database: values.database,
    steps,
    baseline: values.baseline,
  };
}

function migrationsDirectory(args: Arguments, options: CommandOptions): string {
  const directory =
    args.migrations ?? options.configuredMigrations(args.section);
  if (directory === undefined) {
    throw new Error(
      `No migrations directory: set ${args.section}.migrations in the config files, or pass --migrations.`,
    );
  }
  return directory;
}

/** The tables a module exports, found by importing it. */
async function loadTables(path: string): Promise<AnyTable[]> {
  if (!existsSync(path)) {
    throw new Error(
      `${path} does not exist: pass --schema <module>, the file that exports the tables.`,
    );
  }
  const exported: unknown = await import(pathToFileURL(resolve(path)).href);
  const tables = tablesIn(
    typeof exported === 'object' && exported !== null
      ? Object.values(exported)
      : [],
  );
  if (tables.length === 0) {
    throw new Error(`${path} exports no table().`);
  }
  return tables;
}

async function generate(
  args: Arguments & { name: string },
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const tables = await loadTables(args.schema);
  const directory = migrationsDirectory(args, options);
  await mkdir(directory, { recursive: true });
  const generated = await generateMigration({
    tables,
    current: await options.current(directory, args.url),
    dialect: options.dialect,
    directory,
    name: args.name,
  });
  if (generated === undefined) {
    output.out(
      'The migrations already produce the tables; nothing to generate.',
    );
    return 0;
  }
  output.out(`Wrote ${generated.file}`);
  await reportIndex(directory, options, output);
  for (const change of generated.changes) {
    output.out(`  ${describeChange(change)}`);
  }
  for (const warning of generated.warnings) {
    output.error(`warning: ${warning}`);
  }
  return 0;
}

async function check(
  args: Arguments,
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const tables = await loadTables(args.schema);
  const directory = migrationsDirectory(args, options);
  await mkdir(directory, { recursive: true });
  const changes = schemaChanges(
    tables,
    await options.current(directory, args.url),
    options.dialect,
  );
  for (const change of changes) {
    output.error(describeChange(change));
  }
  if (changes.length > 0) {
    output.error(
      `Generate a migration with: ${options.program} generate <name>`,
    );
    return 1;
  }
  output.out('The migrations produce the tables.');
  return checkIndex(directory, options, output);
}

async function checkIndex(
  directory: string,
  { program }: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const differences = await indexDifferences(directory);
  for (const difference of differences) {
    output.error(difference);
  }
  if (differences.length > 0) {
    output.error(`Write the list again with: ${program} index`);
  }
  return differences.length === 0 ? 0 : 1;
}

function namesOf({ program, dialect }: CommandOptions): {
  program: string;
  importFrom: string;
} {
  return { program, importFrom: dialect.importFrom };
}

async function writeIndex(
  args: Arguments,
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const directory = migrationsDirectory(args, options);
  await mkdir(directory, { recursive: true });
  const path = await writeMigrationsIndex(directory, namesOf(options));
  output.out(`Wrote ${path}`);
  return 0;
}

async function generateBaseline(
  args: Arguments & { name: string },
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  if (options.existing === undefined) {
    throw new Error(`${options.program} has no --baseline.`);
  }
  if (args.url === undefined) {
    throw new Error('--baseline needs --url, with the database to read.');
  }
  const directory = migrationsDirectory(args, options);
  await mkdir(directory, { recursive: true });
  const { file, names, others, missing, warnings } = await writeBaseline({
    database: options.existing,
    url: args.url,
    tables: await loadTables(args.schema),
    dialect: options.dialect,
    directory,
    name: args.name,
  });
  output.out(`Wrote ${file}, with these tables: ${names.join(', ')}`);
  if (others.length > 0) {
    output.out(
      `Left out, since --schema does not have them: ${others.join(', ')}`,
    );
  }
  if (missing.length > 0) {
    output.out(
      `Not in the database, so for the next generate: ${missing.join(', ')}`,
    );
  }
  await reportIndex(directory, options, output);
  for (const warning of warnings) {
    output.error(`warning: ${warning}`);
  }
  return 0;
}

async function reportIndex(
  directory: string,
  options: CommandOptions,
  output: CommandOutput,
): Promise<void> {
  const index = await updateMigrationsIndex(directory, namesOf(options));
  if (index !== undefined) {
    output.out(`Updated ${index}`);
  }
}

type DatabaseCommand = 'migrate' | 'status' | 'rollback';

async function onDatabase(
  args: Arguments & { readonly command: DatabaseCommand },
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const { command } = args;
  const directory = migrationsDirectory(args, options);
  const lines = await options.withMigrator(
    args.section,
    args.database,
    async (migrator) => {
      if (command === 'migrate') {
        const applied = await migrator.migrate(directory);
        return applied.length === 0
          ? ['The database is up to date.']
          : applied.map((name) => `Applied ${name}`);
      }
      if (command === 'rollback') {
        const undone = await migrator.rollback(directory, args.steps);
        return undone.map((name) => `Rolled back ${name}`);
      }
      const states = await migrator.status(directory);
      return states.map(({ name, state }) => `${state.padEnd(8)}${name}`);
    },
  );
  for (const line of lines) {
    output.out(line);
  }
  return 0;
}

const DATABASE_COMMANDS = new Set(['migrate', 'status', 'rollback']);

function isDatabaseCommand(
  command: string | undefined,
): command is DatabaseCommand {
  return command !== undefined && DATABASE_COMMANDS.has(command);
}

/**
 * Runs a database package's migration command: `generate <name>` writes a
 * migration, `check` fails when one is missing, `index` lists them in a
 * module, `migrate` applies the pending ones, `status` lists them, and `rollback` undoes the last ones
 * applied. Resolves with the exit code.
 */
export async function runSchemaCommand(
  argv: readonly string[],
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  try {
    return await dispatch(argv, options, output);
  } catch (error) {
    output.error(withCauses(error));
    return 1;
  }
}

async function dispatch(
  argv: readonly string[],
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const args = parse(argv, options);
  if (args !== undefined && isDatabaseCommand(args.command)) {
    return onDatabase({ ...args, command: args.command }, options, output);
  }
  if (args?.command === 'index') {
    return writeIndex(args, options, output);
  }
  if (args?.command === 'check') {
    return check(args, options, output);
  }
  if (args?.command === 'generate' && args.name !== undefined) {
    const write = args.baseline ? generateBaseline : generate;
    return write({ ...args, name: args.name }, options, output);
  }
  output.error(usage(options));
  return 2;
}

/**
 * Runs the schema command a database package's bin script names, with the
 * process's arguments and output, and sets its exit code.
 *
 * ```ts
 * #!/usr/bin/env node
 * await runSchemaCli(postgresCommand());
 * ```
 */
export async function runSchemaCli(options: CommandOptions): Promise<void> {
  const program = process.env['TESSELLATION_PROGRAM'] ?? options.program;
  process.exitCode = await runSchemaCommand(
    process.argv.slice(2),
    { ...options, program },
    {
      out: (line) => process.stdout.write(`${line}\n`),
      error: (line) => process.stderr.write(`${line}\n`),
    },
  );
}
