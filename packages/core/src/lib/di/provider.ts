import type { ProviderToken, Type } from './token.js';

interface BaseProvider<T> {
  /** The token this provider supplies a value for. */
  provide: ProviderToken<T>;
  /**
   * When true, this provider contributes one entry to an array of values for
   * the token instead of replacing it. Every provider for a multi token must
   * set `multi: true`.
   */
  multi?: boolean;
}

/** Supplies a fixed value. The injector does not own or dispose it. */
export interface ValueProvider<T = unknown> extends BaseProvider<T> {
  useValue: T;
}

/** Instantiates a class. The injector owns and disposes the instance. */
export interface ClassProvider<T = unknown> extends BaseProvider<T> {
  useClass: Type<T>;
}

/**
 * Calls a function to create the value. The function runs in an injection
 * context, so it can call `inject()`. The injector owns and disposes the result.
 */
export interface FactoryProvider<T = unknown> extends BaseProvider<T> {
  useFactory: () => T;
}

/** Makes the token an alias for another token. */
export interface ExistingProvider<T = unknown> extends BaseProvider<T> {
  useExisting: ProviderToken<T>;
}

/**
 * Anything that can be listed in `providers`: a class (shorthand for
 * `{ provide: X, useClass: X }`), a provider object, or a nested array of
 * providers. Nested arrays let a `provideX()` function return a group.
 */
export type Provider =
  | Type<unknown>
  | ValueProvider
  | ClassProvider
  | FactoryProvider
  | ExistingProvider
  | readonly Provider[];
