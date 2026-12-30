import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bootstrapApplication,
  createApplication,
  inject,
  InjectionToken,
  onStart,
  provide,
  provideCommand,
  provideConfigValues,
  provideHealthServer,
  provideJob,
  type Provider,
  runCommand,
} from '../../index.js';

let out = '';
let err = '';

beforeEach(() => {
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    out += String(text);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    err += String(text);
    return true;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const Prefix = new InjectionToken<string>('PREFIX');
const SIGNAL = 'SIGUSR2';

function seed(ran: unknown[]): Provider {
  return provideCommand({
    name: 'seed',
    description: 'Adds sample projects',
    usage: '[<name>...]',
    options: {
      count: { type: 'string', default: '10', description: 'How many' },
      force: { type: 'boolean', short: 'f' },
    },
    run: ({ values, args }) => {
      const count: string = values.count;
      const force: boolean | undefined = values.force;
      ran.push([inject(Prefix), count, force, args]);
    },
  });
}

function providers(...own: Provider[]): Provider[] {
  return [
    provideConfigValues({ logging: { level: 'silent' } }),
    provide(Prefix, { useValue: 'p' }),
    ...own,
  ];
}

describe('runCommand()', () => {
  it('parses the arguments and runs in the injection context', async () => {
    const ran: unknown[] = [];
    await using app = createApplication({ providers: providers(seed(ran)) });
    expect(await runCommand(app, ['seed'])).toBe(0);
    expect(app.state).toBe('running');
    expect(await runCommand(app, ['seed', 'a', '-f', '--count=3', 'b'])).toBe(
      0,
    );
    expect(ran).toEqual([
      ['p', '10', undefined, []],
      ['p', '3', true, ['a', 'b']],
    ]);
  });

  it('explains the commands and their options', async () => {
    const app = createApplication({
      providers: providers(
        seed([]),
        provideCommand({ name: 'backfill', run: () => undefined }),
      ),
    });
    expect(await runCommand(app, ['--help'])).toBe(0);
    expect(out).toBe(
      [
        'Usage: run <command> [options]\n',
        '  backfill',
        '  doctor    Looks for mistakes to fix before going to production',
        '  seed      Adds sample projects\n',
      ].join('\n'),
    );
    out = '';
    expect(await runCommand(app, ['seed', '--help'])).toBe(0);
    expect(out).toBe(
      [
        'Usage: run seed [<name>...] [options]\n',
        'Adds sample projects\n',
        '  --count <value>  How many (default: 10)',
        '  -f, --force\n',
      ].join('\n'),
    );
    expect(await runCommand(app, [])).toBe(2);
    expect(app.state).toBe('created');
  });

  it('refuses commands, options and arguments it does not know', async () => {
    const app = createApplication({
      providers: providers(
        seed([]),
        provideCommand({ name: 'plain', run: () => undefined }),
      ),
    });
    expect(await runCommand(app, ['sed'])).toBe(2);
    expect(err).toContain('There is no command "sed".\n\nUsage: run <command>');
    err = '';
    expect(await runCommand(app, ['seed', '--cuont', '1'])).toBe(2);
    expect(err).toContain("Unknown option '--cuont'");
    expect(err).toContain('Usage: run seed');
    expect(await runCommand(app, ['plain', 'extra'])).toBe(2);
    expect(app.state).toBe('created');
  });

  it('refuses names that are invalid or taken', async () => {
    expect(() => provideCommand({ name: '--x', run: () => undefined })).toThrow(
      'Invalid command name "--x".',
    );
    const app = createApplication({ providers: providers(seed([]), seed([])) });
    await expect(runCommand(app, ['seed'])).rejects.toThrow(
      'Two commands are named "seed".',
    );
  });
});

describe('bootstrapApplication() with run', () => {
  it('starts what the command needs, and stops when it ends', async () => {
    const events: string[] = [];
    const job = vi.fn();
    const app = await bootstrapApplication({
      args: ['run', 'work'],
      providers: providers(
        provideHealthServer({ port: 1 }),
        provideJob({
          name: 'job',
          schedule: { every: 1 },
          run: job,
        }),
        onStart(() => {
          events.push('connect');
          return () => void events.push('disconnect');
        }),
        onStart(
          () => {
            events.push('consume');
            return undefined;
          },
          { commands: false },
        ),
        provideCommand({
          name: 'work',
          run: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            events.push('work');
            return 7;
          },
        }),
      ),
    });
    expect(events).toEqual(['connect', 'work', 'disconnect']);
    expect(job).not.toHaveBeenCalled();
    expect(app.state).toBe('stopped');
    expect(process.exitCode).toBeUndefined();
  });

  it('does not start for a command that says so', async () => {
    const start = vi.fn(() => undefined);
    const run = vi.fn();
    await bootstrapApplication({
      args: ['run', 'offline'],
      providers: providers(
        onStart(start),
        provideCommand({ name: 'offline', start: false, run }),
      ),
    });
    expect(run).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('sets the exit code, and stops, when the command fails', async () => {
    const stopped = vi.fn();
    const all = providers(
      onStart(() => stopped),
      provideCommand({
        name: 'fail',
        run: () => {
          throw new Error('no luck');
        },
      }),
    );
    await expect(
      bootstrapApplication({ args: ['run', 'fail'], providers: all }),
    ).rejects.toThrow('no luck');
    expect(process.exitCode).toBe(1);
    expect(stopped).toHaveBeenCalledOnce();
    await bootstrapApplication({ args: ['run', 'nothing'], providers: all });
    expect(process.exitCode).toBe(2);
  });

  it('does not run a command after a signal while starting', async () => {
    const run = vi.fn();
    await expect(
      bootstrapApplication({
        args: ['run', 'never'],
        signals: [SIGNAL],
        providers: [
          onStart(async ({ signal }) => {
            process.emit(SIGNAL, SIGNAL);
            await sleep(60_000, undefined, { signal });
          }),
          provideCommand({ name: 'never', run }),
          provideConfigValues({ logging: { level: 'silent' } }),
        ],
      }),
    ).rejects.toThrow('Application was stopped during startup.');
    expect(process.exitCode).toBe(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('lets a command finish after a signal, for as long as a shutdown may take', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const events: string[] = [];
    const listeners = process.listenerCount(SIGNAL);
    const run = async (stubborn: boolean): Promise<void> => {
      await bootstrapApplication({
        args: ['run', 'long'],
        signals: [SIGNAL],
        providers: [
          onStart(() => () => void events.push('stopped')),
          provideCommand({
            name: 'long',
            run: async ({ signal }) => {
              setTimeout(() => process.emit(SIGNAL, SIGNAL), 10);
              await new Promise((resolve) =>
                signal.addEventListener('abort', resolve),
              );
              await new Promise((resolve) =>
                setTimeout(resolve, stubborn ? 100 : 5),
              );
              events.push('finished');
            },
          }),
          provideConfigValues({
            logging: { level: 'silent' },
            application: { shutdownTimeout: 50 },
          }),
        ],
      });
    };
    await run(false);
    expect(events).toEqual(['finished', 'stopped']);
    expect(exit).not.toHaveBeenCalled();
    await run(true);
    expect(exit).toHaveBeenCalledWith(1);
    expect(process.listenerCount(SIGNAL)).toBe(listeners);
  });
});
