import { AsyncContext } from '../context/async-context.js';
import { InjectionContextError } from './errors.js';
import type { Injector } from './injector.js';
import type { ProviderToken } from './token.js';

export interface InjectOptions {
  /** Return `undefined` instead of throwing when no provider exists. */
  optional?: boolean;
  /** Only look in the current injector, not its parents. */
  self?: boolean;
  /** Skip the current injector and start looking in its parent. */
  skipSelf?: boolean;
}

const context = new AsyncContext<Injector>('injection context');

/**
 * Resolves a dependency from the current injection context: a field
 * initializer, constructor or provider factory, or anything run by
 * `runInInjectionContext()`, including after an `await`. Route handlers,
 * middleware, lifecycle hooks, jobs and health checks run in one.
 *
 * ```ts
 * class UserService {
 *   private readonly db = inject(Database);
 * }
 *
 * r.post('/users', {
 *   handler: async ({ body }) => {
 *     const user = await inject(UserService).create(body);
 *     inject(Mailer).welcome(user);
 *     return created(user);
 *   },
 * });
 * ```
 */
export function inject<T>(
  token: ProviderToken<T>,
  options: InjectOptions & { optional: true },
): T | undefined;
export function inject<T>(token: ProviderToken<T>, options?: InjectOptions): T;
export function inject<T>(
  token: ProviderToken<T>,
  options?: InjectOptions,
): T | undefined {
  const injector = context.get();
  if (injector === undefined) {
    throw new InjectionContextError('inject');
  }

  return injector.get(token, options);
}

/**
 * Runs `fn` with `injector` as the injection context, which carries across
 * its awaits and into callbacks it schedules.
 */
export function runInInjectionContext<R>(injector: Injector, fn: () => R): R {
  return context.run(injector, fn);
}

/** Throws unless called from an injection context. */
export function assertInInjectionContext(fn: string): void {
  if (context.get() === undefined) {
    throw new InjectionContextError(fn);
  }
}
