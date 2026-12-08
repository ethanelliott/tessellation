import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** Undoes what a start hook did. Runs in the application's injection context. */
export type StopHook = () => void | Promise<void>;

/**
 * Runs in the application's injection context. Return a {@link StopHook} to
 * have it run when the application stops.
 */
export type StartHook = () =>
  StopHook | undefined | Promise<StopHook | undefined>;

export const START_HOOKS = new InjectionToken<StartHook[]>('START_HOOKS');

/**
 * Runs `hook` on start. Start hooks run one at a time, in provider order.
 *
 * When the application stops, the stop hooks that start hooks returned run in
 * reverse order, before the injector disposes what it created. Only hooks
 * that finished starting are stopped, also when a later start hook fails.
 *
 * @example
 * ```ts
 * onStart(async () => {
 *   const server = inject(Server);
 *   await server.listen();
 *   return () => server.close();
 * })
 * ```
 */
export function onStart(hook: StartHook): Provider {
  return provide(START_HOOKS, { useValue: hook, multi: true });
}
