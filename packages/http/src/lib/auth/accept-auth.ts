import { annotate } from '../annotate.js';
import type { Middleware } from '../routes.js';

const ACCEPTS = Symbol('accepts');

/**
 * Opens the routes it is on to an `AuthStrategy` that has `optIn`, by name.
 * It doesn't ask for credentials: `authenticated()` does. Give it
 * `middleware` to run on these routes too, such as a check of what the
 * credentials may do.
 *
 * ```ts
 * provideAuth(sessionAuth(), apiKeyAuth({ keys, optIn: true }));
 * routes('/orders', { middleware: [authenticated(), acceptAuth('apiKey')] }, orderRoutes);
 * ```
 */
export function acceptAuth(
  strategy: string,
  middleware: Middleware = async (_context, next) => next(),
): Middleware {
  return annotate(middleware, {
    [ACCEPTS]: new Set([...acceptedBy(middleware), strategy]),
  });
}

export function acceptedAuth(
  middleware: readonly Middleware[],
): ReadonlySet<string> {
  return new Set(middleware.flatMap((entry) => [...acceptedBy(entry)]));
}

function acceptedBy(middleware: Middleware): ReadonlySet<string> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only acceptAuth() has the symbol to set.
  return (Reflect.get(middleware, ACCEPTS) as Set<string> | undefined) ?? NONE;
}

const NONE: ReadonlySet<string> = new Set();
