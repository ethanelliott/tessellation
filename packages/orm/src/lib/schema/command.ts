import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { AnyTable } from '../table.js';
import { describeChange } from './diff.js';
import {
  generateMigration,
  schemaChanges,
  type SchemaDialect,
} from './generate.js';
import { type DatabaseSchema, tablesIn } from './schema.js';

export interface CommandOptions {
  /** The command's name, for usage and messages. */
  readonly program: string;
  readonly dialect: SchemaDialect;
  /** The schema the migrations in `directory` produce, built in a scratch database. */
  readonly current: (
    directory: string,
    url: string | undefined,
  ) => Promise<DatabaseSchema>;
  /** Undoes the last `steps` migrations applied to `database`, resolving with their names. */
  readonly rollback: (
    directory: string,
    database: string,
    steps: number,
  ) => Promise<string[]>;
}

export interface CommandOutput {
  readonly out: (line: string) => void;
  readonly error: (line: string) => void;
}

interface Arguments {
  readonly command: string | undefined;
  readonly name: string | undefined;
  readonly schema: string | undefined;
  readonly migrations: string;
  readonly url: string | undefined;
  readonly database: string | undefined;
  readonly steps: number;
}

function usage(program: string): string {
  return [
    `Usage: ${program} generate <name> --schema <module> --migrations <directory> [--url <url>]`,
    `       ${program} check --schema <module> --migrations <directory> [--url <url>]`,
    `       ${program} rollback --migrations <directory> --database <database> [--steps <n>]`,
    '',
    'generate  writes a migration from the migrations so far to the tables the module exports',
    'check     exits 1 when the migrations do not produce the tables the module exports',
    'rollback  runs the down steps of the last migrations applied to the database',
    '',
    '--url names a scratch database for generate and check; --database the one to roll back.',
  ].join('\n');
}

function parse(argv: readonly string[]): Arguments | undefined {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      schema: { type: 'string' },
      migrations: { type: 'string' },
      url: { type: 'string' },
      database: { type: 'string' },
      steps: { type: 'string', default: '1' },
    },
  });
  const [command, name] = positionals;
  const steps = Number(values.steps);
  if (
    values.migrations === undefined ||
    !Number.isInteger(steps) ||
    steps < 1
  ) {
    return undefined;
  }
  return {
    command,
    name,
    schema: values.schema,
    migrations: values.migrations,
    url: values.url,
    database: values.database,
    steps,
  };
}

/** The tables a module exports, found by importing it. */
export async function loadTables(path: string): Promise<AnyTable[]> {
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

type SchemaArguments = Arguments & { readonly schema: string };

async function generate(
  args: SchemaArguments & { name: string },
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const tables = await loadTables(args.schema);
  await mkdir(args.migrations, { recursive: true });
  const generated = await generateMigration({
    tables,
    current: await options.current(args.migrations, args.url),
    dialect: options.dialect,
    directory: args.migrations,
    name: args.name,
  });
  if (generated === undefined) {
    output.out(
      'The migrations already produce the tables; nothing to generate.',
    );
    return 0;
  }
  output.out(`Wrote ${generated.file}`);
  for (const change of generated.changes) {
    output.out(`  ${describeChange(change)}`);
  }
  for (const warning of generated.warnings) {
    output.error(`warning: ${warning}`);
  }
  return 0;
}

async function check(
  args: SchemaArguments,
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const tables = await loadTables(args.schema);
  await mkdir(args.migrations, { recursive: true });
  const changes = schemaChanges(
    tables,
    await options.current(args.migrations, args.url),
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
  return 0;
}

async function rollback(
  args: Arguments & { readonly database: string },
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const undone = await options.rollback(
    args.migrations,
    args.database,
    args.steps,
  );
  for (const name of undone) {
    output.out(`Rolled back ${name}`);
  }
  return 0;
}

/**
 * Runs a database package's migration command: `generate <name>` writes a
 * migration, `check` fails when one is missing, and `rollback` undoes the
 * last ones applied. Resolves with the exit code.
 */
export async function runSchemaCommand(
  argv: readonly string[],
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const args = parse(argv);
  const schema = args?.schema;
  if (args?.command === 'rollback' && args.database !== undefined) {
    return rollback({ ...args, database: args.database }, options, output);
  }
  if (args?.command === 'check' && schema !== undefined) {
    return check({ ...args, schema }, options, output);
  }
  if (
    args?.command === 'generate' &&
    args.name !== undefined &&
    schema !== undefined
  ) {
    return generate({ ...args, schema, name: args.name }, options, output);
  }
  output.error(usage(options.program));
  return 2;
}
