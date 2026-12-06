import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** Runs in the application's injection context. May return a promise. */
export type LifecycleHook = () => unknown;

export const START_HOOKS = new InjectionToken<LifecycleHook[]>('START_HOOKS');

export const SHUTDOWN_HOOKS = new InjectionToken<LifecycleHook[]>(
  'SHUTDOWN_HOOKS',
);

/** Runs `hook` on start. Start hooks run one at a time, in provider order. */
export function onStart(hook: LifecycleHook): Provider {
  return provide(START_HOOKS, { useValue: hook, multi: true });
}

/**
 * Runs `hook` on stop, before the injector is destroyed, in reverse provider
 * order. Also runs when startup fails, even if its start hook did not.
 */
export function onShutdown(hook: LifecycleHook): Provider {
  return provide(SHUTDOWN_HOOKS, { useValue: hook, multi: true });
}
