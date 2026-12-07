import { tokenName } from './token.js';

function formatPath(path: readonly unknown[]): string {
  return path.map(tokenName).join(' -> ');
}

/** No provider was found for a token in the injector or any of its parents. */
export class NoProviderError extends Error {
  override readonly name = 'NoProviderError';

  constructor(
    readonly token: unknown,
    readonly path: readonly unknown[],
    hint?: string,
  ) {
    super(
      `No provider for ${tokenName(token)}${
        path.length > 1 ? ` (resolving ${formatPath(path)})` : ''
      }${hint === undefined ? '' : `. ${hint}`}`,
    );
  }
}

/** A token depends on itself, directly or through other tokens. */
export class CircularDependencyError extends Error {
  override readonly name = 'CircularDependencyError';

  constructor(readonly path: readonly unknown[]) {
    super(`Circular dependency: ${formatPath(path)}`);
  }
}

/** `inject()` was called outside of an injection context. */
export class InjectionContextError extends Error {
  override readonly name = 'InjectionContextError';

  constructor(fn: string) {
    super(
      `${fn}() must be called from an injection context: a class field ` +
        `initializer or constructor, a provider factory, a route handler, ` +
        `middleware, lifecycle hook, job or health check, or a function run ` +
        `with runInInjectionContext(). Code started outside of those, such ` +
        `as a module-level timer, has none.`,
    );
  }
}

/** A provider is malformed. */
export class InvalidProviderError extends Error {
  override readonly name = 'InvalidProviderError';

  constructor(
    readonly provider: unknown,
    reason: string,
  ) {
    super(`Invalid provider: ${reason}`);
  }
}

/** The injector has already been destroyed. */
export class InjectorDestroyedError extends Error {
  override readonly name = 'InjectorDestroyedError';

  constructor(injectorName: string) {
    super(`Injector "${injectorName}" has already been destroyed.`);
  }
}
