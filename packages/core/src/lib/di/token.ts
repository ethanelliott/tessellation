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
 * ```ts
 * export const PORT = new InjectionToken<number>('PORT');
 * ```
 */
export class InjectionToken<T> {
  /**
   * Phantom field that carries `T` so tokens for different types are not
   * interchangeable. It never exists at runtime.
   */
  declare private readonly __type?: T;

  constructor(readonly description: string) {}

  toString(): string {
    return `InjectionToken(${this.description})`;
  }
}

/** Anything that can be passed to `inject()` or `Injector.get()`. */
export type ProviderToken<T> = AbstractType<T> | InjectionToken<T>;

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
