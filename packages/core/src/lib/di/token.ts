/** A class, possibly abstract, usable as an injection token. */
export type AbstractType<T> = abstract new (...args: never[]) => T;

/** A class the injector can instantiate: no constructor arguments. */
export type Type<T> = new () => T;

/**
 * A token for a value that is not a class. With a `factory`, the root
 * injector provides it without registration.
 *
 * ```ts
 * export const PORT = new InjectionToken<number>('PORT');
 * export const CLOCK = new InjectionToken('CLOCK', { factory: () => Date.now });
 * ```
 */
export class InjectionToken<T> {
  declare private readonly phantomType?: T;

  /** Creates the default value in the root injector, if set. */
  readonly factory: (() => T) | undefined;

  constructor(
    readonly description: string,
    options?: { factory?: () => T },
  ) {
    this.factory = options?.factory;
  }

  toString(): string {
    return `InjectionToken(${this.description})`;
  }
}

/** Anything that can be passed to `inject()` or `Injector.get()`. */
export type ProviderToken<T> = AbstractType<T> | InjectionToken<T>;

/**
 * A class's static `providedIn` (not inherited). With `'root'`, the root
 * injector creates the class on first use, so it needs no provider. Without
 * it, the class must be listed in providers: an abstract class can never be
 * created by mistake.
 *
 * ```ts
 * export class ProjectStore {
 *   static readonly providedIn = 'root';
 * }
 * ```
 */
export type ProvidedIn = 'root';

export function tokenName(token: unknown): string {
  if (token instanceof InjectionToken) {
    return token.description;
  }

  if (typeof token === 'function') {
    return token.name === '' ? '<anonymous class>' : token.name;
  }

  return String(token);
}
