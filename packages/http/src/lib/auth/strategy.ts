import {
  AsyncContext,
  inject,
  InjectionContextError,
  InjectionToken,
} from '@tessellation/core';

import { unauthorized } from '../errors.js';
import type { HttpRequest } from '../request.js';
import type { Middleware } from '../routes.js';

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
 * A way of authenticating requests. `authenticate()` returns a principal,
 * `undefined` when it has no credentials to check, or throws when they are
 * invalid.
 */
export interface AuthStrategy {
  readonly name: string;
  /** The OpenAPI security scheme describing this strategy. */
  readonly scheme?: Readonly<Record<string, unknown>>;
  /**
   * How to authenticate, such as `Basic realm="api"`, for the
   * `WWW-Authenticate` header of the 401 for a request without credentials.
   * Defaults to `Bearer` when `scheme` is of that kind.
   */
  readonly challenge?: string;
  /**
   * Refuses with 403 whoever this strategy authenticates, except on routes
   * whose middleware has `acceptAuth()` with its name: for credentials that
   * should not do everything their owner can.
   */
  readonly optIn?: boolean;
  /** Runs around `authenticate()` and the rest of the request, to change the reply. */
  readonly middleware?: Middleware;
  authenticate: (
    request: HttpRequest,
  ) => Principal | undefined | Promise<Principal | undefined>;
}

/** The strategies registered with `provideAuth()`, tried in order. */
export const AUTH_STRATEGIES = new InjectionToken<AuthStrategy[]>(
  'AUTH_STRATEGIES',
);

export const CurrentPrincipal = new AsyncContext<Principal>('principal');

/**
 * The principal of the current request, set by `provideAuth()`. Throws 401
 * when the request is not authenticated; with `{ optional: true }` it returns
 * `undefined` instead, like `inject()`.
 *
 * @example
 * ```ts
 * handler: () => inject(Orders).forUser(principal().id)
 * handler: () => ({ user: principal({ optional: true })?.id ?? null })
 * ```
 */
export function principal(options: { optional: true }): Principal | undefined;
export function principal(options?: { optional?: false }): Principal;
export function principal(options?: {
  optional?: boolean;
}): Principal | undefined {
  const current = CurrentPrincipal.get();
  if (current === undefined && options?.optional !== true) {
    throw unauthorized('Authentication is required.', {
      code: 'authentication_required',
      headers: challengeHeaders(),
    });
  }
  return current;
}

function challengeHeaders(): Record<string, string> {
  const challenges = registeredStrategies()
    .map(challengeOf)
    .filter((challenge) => challenge !== undefined);
  return challenges.length === 0
    ? {}
    : { 'www-authenticate': [...new Set(challenges)].join(', ') };
}

function registeredStrategies(): readonly AuthStrategy[] {
  try {
    return inject(AUTH_STRATEGIES, { optional: true }) ?? [];
  } catch (error) {
    if (error instanceof InjectionContextError) {
      return [];
    }
    throw error;
  }
}

function challengeOf({ challenge, scheme }: AuthStrategy): string | undefined {
  return challenge ?? (isBearer(scheme) ? 'Bearer' : undefined);
}

function isBearer(scheme: AuthStrategy['scheme']): boolean {
  return (
    scheme?.['type'] === 'http' &&
    String(scheme['scheme']).toLowerCase() === 'bearer'
  );
}
