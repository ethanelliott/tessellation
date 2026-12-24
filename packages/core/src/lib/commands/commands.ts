import type { parseArgs } from 'node:util';

import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** An option of a command: `--count 10`, or `--force` for a boolean. */
export interface CommandOption {
  type: 'boolean' | 'string';
  /** Shown by `--help`. */
  description?: string;
  /** One letter: `f` for `-f`. */
  short?: string;
  /** The option may be given several times, and is an array. */
  multiple?: boolean;
  /** The value when the option is not given. */
  default?: boolean | string | string[];
}

/** The options of a command, by name. */
export type CommandOptions = Readonly<Record<string, CommandOption>>;

/** What a command was run with. */
export interface CommandContext<Options extends CommandOptions> {
  /** The options given, or their defaults. */
  readonly values: ReturnType<typeof parseArgs<{ options: Options }>>['values'];
  /** The arguments that are not options. */
  readonly args: readonly string[];
  /** Aborted by SIGINT or SIGTERM. The application stops once the command has finished. */
  readonly signal: AbortSignal;
}

/** A task to run with the application's providers, such as seeding a database. */
export interface CommandDefinition<Options extends CommandOptions> {
  name: string;
  /** Shown by `--help`. */
  description?: string;
  /** The arguments the command takes, for `--help`: `<file>`. A command without it takes none. */
  usage?: string;
  options?: Options;
  /**
   * Set false for a command that needs no database or other connection. The
   * application is then not started: start hooks do not run. Defaults to true.
   */
  start?: boolean;
  /** Runs in the injection context. Throw to fail with exit code 1. What it returns is ignored. */
  run: (context: CommandContext<Options>) => unknown;
}

export interface RegisteredCommand extends Omit<
  CommandDefinition<CommandOptions>,
  'run'
> {
  readonly run: (context: CommandContext<CommandOptions>) => unknown;
}

export const COMMANDS = new InjectionToken<RegisteredCommand[]>('COMMANDS');

/**
 * Adds a command that `bootstrapApplication()` runs instead of serving, for
 * `node src/main.ts run <name>` or `tessellation run <name>`. The
 * application starts with its database and other connections, but does not
 * listen, run jobs or take work from queues. It stops when the command ends.
 *
 * @example
 * ```ts
 * provideCommand({
 *   name: 'seed',
 *   description: 'Adds sample projects',
 *   options: { count: { type: 'string', default: '10' } },
 *   run: ({ values }) => inject(Projects).seed(Number(values.count)),
 * });
 * ```
 */
export function provideCommand<const Options extends CommandOptions>(
  command: CommandDefinition<Options>,
): Provider {
  if (!/^[a-z][\w:-]*$/.test(command.name)) {
    throw new Error(
      `Invalid command name "${command.name}". Use letters, digits, "-", "_" and ":", starting with a lower-case letter.`,
    );
  }
  return provide(COMMANDS, {
    useValue: command,
    multi: true,
  });
}
