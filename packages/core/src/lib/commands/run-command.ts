import { parseArgs } from 'node:util';

import type { Application } from '../application/application.js';
import { runInInjectionContext } from '../di/inject.js';
import { doctorCommand } from '../doctor/run-doctor.js';
import { errorMessage } from '../util/errors.js';
import {
  type CommandContext,
  type CommandOption,
  type CommandOptions,
  COMMANDS,
  type RegisteredCommand,
} from './commands.js';
import {
  MIGRATED_DATABASES,
  MIGRATION_COMMANDS,
} from './migration-commands.js';

/** How `runCommand()` runs a command. */
export interface RunCommandOptions {
  /** Passed to the command. */
  signal?: AbortSignal;
}

const HELP: CommandOption = { type: 'boolean', short: 'h' };

/**
 * Runs a command given to `provideCommand()`, as `node src/main.ts run`
 * does, and resolves to the exit code: 2 for wrong arguments, 1 when `doctor`
 * finds a problem, else 0. It starts the application if the
 * command needs that, and leaves it running. Rejects with what the command
 * throws. Use it to test commands.
 *
 * ```ts
 * expect(await runCommand(app, ['seed', '--count', '3'])).toBe(0);
 * ```
 */
export async function runCommand(
  app: Application,
  argv: readonly string[],
  { signal = new AbortController().signal }: RunCommandOptions = {},
): Promise<number> {
  const commands = commandsOf(app);
  const name = argv.at(0);
  if (name === undefined || name === '--help' || name === '-h') {
    process.stdout.write(listing(commands));
    return name === undefined ? 2 : 0;
  }
  const command = commands.get(name);
  if (command === undefined) {
    return misused(`There is no command "${name}".`, listing(commands));
  }
  const parsed = parse(command, argv.slice(1));
  if (typeof parsed === 'string') {
    return misused(parsed, help(command));
  }
  if (parsed.help) {
    process.stdout.write(help(command));
    return 0;
  }
  if (command.start !== false) {
    await app.start();
  }
  const result = await runInInjectionContext(app.injector, () =>
    command.run({ ...parsed, signal }),
  );
  return command === doctorCommand && result === false ? 1 : 0;
}

function commandsOf(app: Application): Map<string, RegisteredCommand> {
  const commands = new Map<string, RegisteredCommand>();
  for (const command of app.injector.get(COMMANDS, { optional: true }) ?? []) {
    if (commands.has(command.name)) {
      throw new Error(`Two commands are named "${command.name}".`);
    }
    commands.set(command.name, command);
  }
  const databases =
    app.injector.get(MIGRATED_DATABASES, { optional: true }) ?? [];
  for (const command of [
    doctorCommand,
    ...(databases.length === 0 ? [] : MIGRATION_COMMANDS),
  ]) {
    if (!commands.has(command.name)) {
      commands.set(command.name, command);
    }
  }
  return commands;
}

type Parsed = Pick<CommandContext<CommandOptions>, 'args' | 'values'> & {
  readonly help: boolean;
};

function parse(
  { options = {}, usage }: RegisteredCommand,
  args: string[],
): Parsed | string {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: usage !== undefined,
      options: { help: HELP, ...options },
    });
    return {
      values,
      args: positionals,
      help: values.help === true && !Object.hasOwn(options, 'help'),
    };
  } catch (error) {
    return errorMessage(error);
  }
}

function misused(problem: string, usage: string): number {
  process.stderr.write(`${problem}\n\n${usage}`);
  return 2;
}

function listing(commands: ReadonlyMap<string, RegisteredCommand>): string {
  const rows = [...commands.values()]
    .map(({ name, description = '' }) => [name, description] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));
  return `Usage: run <command> [options]\n\n${table(rows)}`;
}

function help({
  name,
  description,
  usage,
  options = {},
}: RegisteredCommand): string {
  const flags = Object.entries(options);
  const title = [
    `Usage: run ${name}`,
    ...(usage === undefined ? [] : [usage]),
    ...(flags.length === 0 ? [] : ['[options]']),
  ].join(' ');
  const rows = flags.map(
    ([flag, option]) => [flagText(flag, option), about(option)] as const,
  );
  return [
    `${title}\n`,
    ...(description === undefined ? [] : [`${description}\n`]),
    ...(rows.length === 0 ? [] : [table(rows)]),
  ].join('\n');
}

function flagText(name: string, { type, short }: CommandOption): string {
  const letter = short === undefined ? '' : `-${short}, `;
  return `${letter}--${name}${type === 'string' ? ' <value>' : ''}`;
}

function about({ description = '', default: value }: CommandOption): string {
  return value === undefined
    ? description
    : `${description} (default: ${String(value)})`.trimStart();
}

function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([name]) => name.length));
  return rows
    .map(([name, text]) => `  ${`${name.padEnd(width)}  ${text}`.trimEnd()}\n`)
    .join('');
}
