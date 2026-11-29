import { InjectionContextError } from './errors.js';
import type { Injector } from './injector.js';
import type { ProviderToken } from './token.js';

export interface InjectOptions {
  /** Return `null` instead of throwing when no provider exists. */
  optional?: boolean;
  /** Only look in the current injector, not its parents. */
  self?: boolean;
  /** Skip the current injector and start looking in its parent. */
  skipSelf?: boolean;
}

/**
 * The injector that `inject()` resolves from. Providers are synchronous, so a
 * plain variable is enough: nothing can interleave while it is set.
 */
let currentInjector: Injector | undefined;

/** @internal Sets the current injector and returns the previous one. */
export function setCurrentInjector(
  injector: Injector | undefined,
): Injector | undefined {
  const previous = currentInjector;
  currentInjector = injector;
  return previous;
}

/**
 * Resolves a dependency from the current injection context.
 *
 * Call it from a class field initializer or constructor, a provider factory,
 * or a function run with `runInInjectionContext()`. It cannot be called after
 * an `await`, because the injection context has ended by then.
 *
 * ```ts
 * class UserService {
 *   private readonly db = inject(Database);
 * }
 * ```
 */
export function inject<T>(
  token: ProviderToken<T>,
  options: InjectOptions & { optional: true },
): T | null;
export function inject<T>(token: ProviderToken<T>, options?: InjectOptions): T;
export function inject<T>(
  token: ProviderToken<T>,
  options?: InjectOptions,
): T | null {
  if (currentInjector === undefined) {
    throw new InjectionContextError('inject');
  }

  return currentInjector.get(token, options);
}

/**
 * Runs `fn` with `injector` as the injection context, so `fn` can call
 * `inject()`. The context lasts only for the synchronous part of `fn`.
 */
export function runInInjectionContext<R>(injector: Injector, fn: () => R): R {
  const previous = setCurrentInjector(injector);
  try {
    return fn();
  } finally {
    setCurrentInjector(previous);
  }
}

/**
 * Throws unless called from an injection context. Use it at the top of
 * helper functions that call `inject()`, so misuse fails with a clear error.
 */
export function assertInInjectionContext(fn: string): void {
  if (currentInjector === undefined) {
    throw new InjectionContextError(fn);
  }
}
