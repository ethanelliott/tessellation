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

let currentInjector: Injector | undefined;

export function setCurrentInjector(
  injector: Injector | undefined,
): Injector | undefined {
  const previous = currentInjector;
  currentInjector = injector;
  return previous;
}

/**
 * Resolves a dependency from the current injection context: a field
 * initializer, constructor, provider factory or `runInInjectionContext()`.
 * Not available after an `await`.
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

/** Runs the synchronous part of `fn` with `injector` as the injection context. */
export function runInInjectionContext<R>(injector: Injector, fn: () => R): R {
  const previous = setCurrentInjector(injector);
  try {
    return fn();
  } finally {
    setCurrentInjector(previous);
  }
}

/** Throws unless called from an injection context. */
export function assertInInjectionContext(fn: string): void {
  if (currentInjector === undefined) {
    throw new InjectionContextError(fn);
  }
}
