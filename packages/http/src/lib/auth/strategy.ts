import { AsyncContext, InjectionToken } from '@tessellation/core';

import { unauthorized } from '../errors.js';
import type { HttpRequest } from '../request.js';

/** Who is making the request. */
export interface Principal {
  /** A stable identifier, such as a user id or JWT `sub`. */
  readonly id: string;
  /** The name of the strategy that authenticated the request. */
  readonly strategy: string;
  readonly roles: readonly string[];
  /** Everything else known about the principal, such as JWT claims. */
  readonly claims: Readonly<Record<string, unknown>>;
}

/**
 * A way of authenticating requests. `authenticate()` returns a principal
 * for valid credentials, `undefined` when the request carries no
 * credentials for this strategy (so the next one is tried), and throws
 * (such as `unauthorized()`) for invalid ones.
 *
 * ```ts
 * const sessionAuth: AuthStrategy = {
 *   name: 'session',
 *   scheme: { type: 'apiKey', in: 'cookie', name: 'sid' },
 *   async authenticate(request) {
 *     const sid = parseCookies(request.header('cookie')).sid;
 *     if (sid === undefined) return undefined;
 *     const session = await sessions.find(sid);
 *     if (session === undefined) throw unauthorized('Session expired.');
 *     return { id: session.userId, strategy: 'session', roles: session.roles, claims: {} };
 *   },
 * };
 * ```
 */
export interface AuthStrategy {
  readonly name: string;
  /** The OpenAPI security scheme describing this strategy. */
  readonly scheme?: Readonly<Record<string, unknown>>;
  authenticate(
    request: HttpRequest,
  ): Principal | undefined | Promise<Principal | undefined>;
}

/** The strategies registered with `provideAuth()`, tried in order. */
export const AUTH_STRATEGIES = new InjectionToken<AuthStrategy[]>(
  'AUTH_STRATEGIES',
);

/** The principal of the current request, set by `provideAuth()`. */
export const CurrentPrincipal = new AsyncContext<Principal>('principal');

/** The current request's principal, if it is authenticated. */
export function principal(): Principal | undefined {
  return CurrentPrincipal.get();
}

/** The current request's principal; throws 401 if it is not authenticated. */
export function requirePrincipal(): Principal {
  const current = CurrentPrincipal.get();
  if (current === undefined) {
    throw unauthorized('Authentication is required.', {
      code: 'authentication_required',
    });
  }
  return current;
}
