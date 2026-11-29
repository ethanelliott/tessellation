import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/**
 * Work to run when the application starts or stops. It runs in the
 * application's injection context, so it can call `inject()` before its first
 * `await`. It may return a promise.
 */
export type LifecycleHook = () => unknown;

/** @internal */
export const START_HOOKS = new InjectionToken<LifecycleHook[]>('START_HOOKS');

/** @internal */
export const SHUTDOWN_HOOKS = new InjectionToken<LifecycleHook[]>(
  'SHUTDOWN_HOOKS',
);

/**
 * Runs `hook` when the application starts. Start hooks run one at a time, in
 * the order their providers are listed, and the application is ready once
 * all of them have finished. List infrastructure (such as the health server)
 * before the modules that depend on it.
 *
 * ```ts
 * onStart(() => inject(Database).connect())
 * ```
 */
export function onStart(hook: LifecycleHook): Provider {
  return provide(START_HOOKS, { useValue: hook, multi: true });
}

/**
 * Runs `hook` when the application stops, before the injector is destroyed.
 * Shutdown hooks run one at a time in the reverse of the order their
 * providers are listed. Use them to stop accepting work and drain what is in
 * flight; release resources with `Symbol.asyncDispose` or `DestroyRef`.
 *
 * Shutdown hooks also run when startup fails part-way, so they must cope with
 * the matching start hook not having run.
 */
export function onShutdown(hook: LifecycleHook): Provider {
  return provide(SHUTDOWN_HOOKS, { useValue: hook, multi: true });
}
