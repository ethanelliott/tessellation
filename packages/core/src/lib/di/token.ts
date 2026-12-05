/**
 * A class that can be used as an injection token. It may be abstract, which
 * lets an abstract class act as an interface that concrete classes provide.
 */
export type AbstractType<T> = abstract new (...args: never[]) => T;

/**
 * A class the injector can instantiate. Injectable classes take no
 * constructor arguments: they obtain their dependencies with `inject()`.
 */
export type Type<T> = new () => T;

/**
 * A token for a value that is not a class: configuration, primitives,
 * interfaces, functions, or collections of multi-providers.
 *
 * Give it a `factory` to make it available in the root injector without a
 * provider, like a class. The factory runs in an injection context.
 *
 * ```ts
 * export const PORT = new InjectionToken<number>('PORT');
 * export const CLOCK = new InjectionToken('CLOCK', { factory: () => Date.now });
 * ```
 */
export class InjectionToken<T> {
  /**
   * Phantom field that carries `T` so tokens for different types are not
   * interchangeable. It never exists at runtime.
   */
  declare private readonly __type?: T;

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
 * Where a class is available without being listed in `providers`. Set it as
 * a static property on the class. It is not inherited: a subclass of a class
 * marked `null` is root-provided unless it sets `providedIn` itself.
 *
 * - `'root'` (the default): the root injector creates it on first use.
 * - `null`: only available where explicitly provided. Use this for abstract
 *   classes used as interfaces, and for services that must be scoped to a
 *   child injector (such as per-request services).
 *
 * ```ts
 * abstract class Clock {
 *   static readonly providedIn: ProvidedIn = null;
 *   abstract now(): number;
 * }
 * ```
 */
export type ProvidedIn = 'root' | null;

/** A readable name for a token, used in error messages. */
export function tokenName(token: unknown): string {
  if (token instanceof InjectionToken) {
    return token.description;
  }

  if (typeof token === 'function') {
    return token.name || '<anonymous class>';
  }

  return String(token);
}
