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
}

export interface CommandOutput {
  readonly out: (line: string) => void;
  readonly error: (line: string) => void;
}

interface Arguments {
  readonly command: string | undefined;
  readonly name: string | undefined;
  readonly schema: string;
  readonly migrations: string;
  readonly url: string | undefined;
}

function usage(program: string): string {
  return [
    `Usage: ${program} generate <name> --schema <module> --migrations <directory> [--url <url>]`,
    `       ${program} check --schema <module> --migrations <directory> [--url <url>]`,
    '',
    'generate  writes a migration from the migrations so far to the tables the module exports',
    'check     exits 1 when the migrations do not produce the tables the module exports',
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
    },
  });
  const [command, name] = positionals;
  if (values.schema === undefined || values.migrations === undefined) {
    return undefined;
  }
  return {
    command,
    name,
    schema: values.schema,
    migrations: values.migrations,
    url: values.url,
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

async function generate(
  args: Arguments & { name: string },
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
  args: Arguments,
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

/**
 * Runs a database package's schema command: `generate <name>` writes a
 * migration, `check` fails when one is missing. Resolves with the exit code.
 */
export async function runSchemaCommand(
  argv: readonly string[],
  options: CommandOptions,
  output: CommandOutput,
): Promise<number> {
  const args = parse(argv);
  if (args?.command === 'check') {
    return check(args, options, output);
  }
  if (args?.command === 'generate' && args.name !== undefined) {
    return generate({ ...args, name: args.name }, options, output);
  }
  output.error(usage(options.program));
  return 2;
}
