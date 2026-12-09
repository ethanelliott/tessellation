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

interface NodeCommand {
  readonly args: string[];
  readonly env: NodeJS.ProcessEnv;
}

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
      ...watched.map((path) => `--watch-path=${path}`),
      ...(existsSync(join(cwd, '.env')) ? ['--env-file=.env'] : []),
      ...(options.nodeArgs ?? []),
      options.entry ?? 'src/main.ts',
    ],
    env: {
      ...env,
      TESSELLATION_PROFILES:
        env['TESSELLATION_PROFILES'] ?? options.profile ?? 'dev',
    },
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
 * the `dev` config profile unless `TESSELLATION_PROFILES` is set. Resolves
 * to the exit code once the application stops.
 */
export async function dev(options: DevOptions = {}): Promise<number> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const entry = options.entry ?? 'src/main.ts';
  if (!existsSync(join(cwd, entry))) {
    process.stderr.write(`tessellation dev: ${entry} does not exist.\n`);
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
  const forward = (signal: NodeJS.Signals): void => {
    for (const child of children) {
      child.kill(signal);
    }
  };
  for (const signal of SIGNALS) {
    process.on(signal, forward);
  }
  return new Promise((done) => {
    app.once('exit', (code, signal) => {
      typecheck?.kill();
      for (const name of SIGNALS) {
        process.off(name, forward);
      }
      done(exitCode(code, signal));
    });
  });
}
