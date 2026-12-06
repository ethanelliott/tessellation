import type { ProviderToken, Type } from './token.js';

interface BaseProvider<T> {
  /** The token this provider supplies a value for. */
  provide: ProviderToken<T>;
  /** Contributes one entry to the token's array. Every provider for the token must set it. */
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

/** Creates the value in an injection context. The injector owns and disposes it. */
export interface FactoryProvider<T = unknown> extends BaseProvider<T> {
  useFactory: () => T;
}

/** Makes the token an alias for another token. */
export interface ExistingProvider<T = unknown> extends BaseProvider<T> {
  useExisting: ProviderToken<T>;
}

/** A class, a provider object, or a nested array of providers. */
export type Provider =
  | Type<unknown>
  | ValueProvider
  | ClassProvider
  | FactoryProvider
  | ExistingProvider
  | readonly Provider[];
