import { COMMAND_MODE } from '../commands/command-mode.js';
import { inject } from '../di/inject.js';
import type { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** Undoes what a start hook did. Runs in the application's injection context. */
export type StopHook = () => void | Promise<void>;

/** What a start hook gets. */
export interface StartContext {
  /**
   * Aborts when the application is stopped while it is still starting, such as
   * by `SIGTERM`. Pass it to whatever the hook waits for: the application
   * stops only once the hook has ended.
   */
  readonly signal: AbortSignal;
}

/**
 * Runs in the application's injection context. Return a {@link StopHook} to
 * have it run when the application stops.
 */
export type StartHook = (
  context: StartContext,
) => StopHook | undefined | Promise<StopHook | undefined>;

/** When a start hook runs. */
export interface StartHookOptions {
  /**
   * Set false for work that belongs to the running service, such as
   * consuming a queue: the hook is then skipped when the application runs a
   * command. Defaults to true.
   */
  commands?: boolean;
}

const START_HOOKS = new InjectionToken<StartHook[]>('START_HOOKS');

const FIRST_START_HOOKS = new InjectionToken<StartHook[]>('FIRST_START_HOOKS');

export function startHooks(injector: Injector): readonly StartHook[] {
  return [FIRST_START_HOOKS, START_HOOKS].flatMap(
    (token) => injector.get(token, { optional: true }) ?? [],
  );
}

/**
 * Runs `hook` on start. Start hooks run one at a time, in provider order.
 *
 * When the application stops, the stop hooks that start hooks returned run in
 * reverse order, before the injector disposes what it created. Only hooks
 * that finished starting are stopped, also when a later start hook fails.
 *
 * Close long-lived timers and sockets in the stop hook: one that stays open
 * keeps the process running after the application has stopped.
 *
 * @example
 * ```ts
 * onStart(async () => {
 *   const server = inject(Server);
 *   await server.listen();
 *   return () => server.close();
 * })
 * ```
 *
 * A hook that waits for something else to be there passes on the `signal`, so
 * that the application can still be stopped:
 *
 * ```ts
 * onStart(async ({ signal }) => {
 *   await retry(() => inject(Broker).connect(), { attempts: 100, signal });
 * })
 * ```
 */
export function onStart(
  hook: StartHook,
  { commands = true }: StartHookOptions = {},
): Provider {
  const useValue = commands ? hook : outsideCommands(hook);
  return provide(START_HOOKS, { useValue, multi: true });
}

export function onStartBeforeOthers(hook: StartHook): Provider {
  return provide(FIRST_START_HOOKS, {
    useValue: outsideCommands(hook),
    multi: true,
  });
}

function outsideCommands(hook: StartHook): StartHook {
  return (context) => (inject(COMMAND_MODE) ? undefined : hook(context));
}
