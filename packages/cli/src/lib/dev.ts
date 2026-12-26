import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

/** How `tessellation dev` runs an application. */
export interface DevOptions {
  /** The file to run. Defaults to `src/main.ts`. */
  entry?: string;
  /** Config profiles, when `TESSELLATION_PROFILES` is not set. Defaults to `dev`. */
  profile?: string;
  /** Also run `tsc --watch` alongside the application. */
  typecheck?: boolean;
  /** Options passed to `node`, such as `--inspect`. */
  nodeArgs?: readonly string[];
  /** The application's directory. Defaults to the working directory. */
  cwd?: string;
}

/** How `tessellation run` runs a command of an application. */
export interface RunOptions {
  /** The command's name and arguments: `['seed', '--count', '3']`. Lists the commands when empty. */
  args: readonly string[];
  /** The file to run. Defaults to `src/main.ts`. */
  entry?: string;
  /** Config profiles, when `TESSELLATION_PROFILES` is not set. Defaults to `dev`. */
  profile?: string;
  /** The application's directory. Defaults to the working directory. */
  cwd?: string;
}

interface NodeCommand {
  readonly args: string[];
  readonly env: NodeJS.ProcessEnv;
}

const MAIN = 'src/main.ts';
const SOURCE_MAPS = '--enable-source-maps';
const WATCHED = ['src', 'config', 'migrations'];
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

export function nodeCommand(
  options: DevOptions,
  env: NodeJS.ProcessEnv,
): NodeCommand {
  const cwd = options.cwd ?? process.cwd();
  const watched = WATCHED.filter((path) => existsSync(join(cwd, path)));
  return {
    args: [
      '--watch',
      SOURCE_MAPS,
      ...watched.map((path) => `--watch-path=${path}`),
      ...envFile(cwd),
      ...(options.nodeArgs ?? []),
      options.entry ?? MAIN,
    ],
    env: withProfile(env, options.profile),
  };
}

function runArguments(options: RunOptions): string[] {
  return [
    SOURCE_MAPS,
    ...envFile(options.cwd ?? process.cwd()),
    options.entry ?? MAIN,
    'run',
    ...options.args,
  ];
}

export function envFile(cwd: string): string[] {
  return existsSync(join(cwd, '.env')) ? ['--env-file=.env'] : [];
}

export function withProfile(
  env: NodeJS.ProcessEnv,
  profile: string | undefined,
): NodeJS.ProcessEnv {
  return {
    ...env,
    TESSELLATION_PROFILES: env['TESSELLATION_PROFILES'] ?? profile ?? 'dev',
  };
}

function isMissingModule(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'MODULE_NOT_FOUND'
  );
}

function typeScriptCompiler(cwd: string): string | undefined {
  const require = createRequire(join(cwd, 'package.json'));
  try {
    return require.resolve('typescript/bin/tsc');
  } catch (error) {
    if (isMissingModule(error)) {
      return undefined;
    }
    throw error;
  }
}

function startTypecheck(cwd: string): ChildProcess | undefined {
  const tsc = typeScriptCompiler(cwd);
  if (tsc === undefined) {
    process.stderr.write(
      'tessellation dev: typescript is not installed here, so --typecheck is off.\n',
    );
    return undefined;
  }
  return spawn(
    process.execPath,
    [tsc, '--noEmit', '--watch', '--preserveWatchOutput'],
    { cwd, stdio: 'inherit' },
  );
}

function exitCode(code: number | null, signal: string | null): number {
  if (code !== null) {
    return code;
  }
  return signal === null ? 1 : 0;
}

/**
 * Runs the application with `node --watch`, restarting it when a file in
 * `src/` or `config/` changes. It loads `.env` when there is one and selects
 * the `dev` config profile unless `TESSELLATION_PROFILES` is set. Stack
 * traces show the source of packages, with `--enable-source-maps`. Resolves
 * to the exit code once the application stops.
 */
export async function dev(options: DevOptions = {}): Promise<number> {
  const cwd = resolve(options.cwd ?? process.cwd());
  if (!entryExists('dev', cwd, options.entry)) {
    return 1;
  }
  const { args, env } = nodeCommand({ ...options, cwd }, process.env);
  const app = spawn(process.execPath, args, { cwd, env, stdio: 'inherit' });
  const children = [app];
  const typecheck =
    options.typecheck === true ? startTypecheck(cwd) : undefined;
  if (typecheck !== undefined) {
    children.push(typecheck);
  }
  const code = await finished(app, children);
  typecheck?.kill();
  return code;
}

/**
 * Runs a command that the application adds with `provideCommand()`, with
 * `node src/main.ts run`. It loads `.env` when there is one and selects the
 * `dev` config profile unless `TESSELLATION_PROFILES` is set. Stack traces
 * show the source of packages, with `--enable-source-maps`. Resolves to the
 * command's exit code.
 *
 * ```ts
 * await runInApplication({ args: ['seed', '--count', '3'] });
 * ```
 */
export async function runInApplication(options: RunOptions): Promise<number> {
  return runWith(options, withProfile(process.env, options.profile), 'run');
}

export async function runWith(
  options: RunOptions,
  env: NodeJS.ProcessEnv,
  command: string,
): Promise<number> {
  const cwd = resolve(options.cwd ?? process.cwd());
  if (!entryExists(command, cwd, options.entry)) {
    return 1;
  }
  const child = spawn(process.execPath, runArguments({ ...options, cwd }), {
    cwd,
    env,
    stdio: 'inherit',
  });
  return finished(child, [child]);
}

function entryExists(
  command: string,
  cwd: string,
  entry: string = MAIN,
): boolean {
  const exists = existsSync(join(cwd, entry));
  if (!exists) {
    process.stderr.write(`tessellation ${command}: ${entry} does not exist.\n`);
  }
  return exists;
}

function finished(
  main: ChildProcess,
  children: readonly ChildProcess[],
): Promise<number> {
  const forward = (signal: NodeJS.Signals): void => {
    for (const child of children) {
      child.kill(signal);
    }
  };
  for (const signal of SIGNALS) {
    process.on(signal, forward);
  }
  return new Promise((done) => {
    main.once('exit', (code, signal) => {
      for (const name of SIGNALS) {
        process.off(name, forward);
      }
      done(exitCode(code, signal));
    });
  });
}
