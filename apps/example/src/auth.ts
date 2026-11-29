import { timingSafeEqual } from 'node:crypto';

import { inject, type ProvidedIn } from '@tessellation/core';
import { HttpRequest, type Middleware, unauthorized } from '@tessellation/http';

import { AuthConfig } from './config.ts';

/**
 * The user making the request, from the `x-api-key` header. Request-scoped:
 * routes list it in `providers`, and it is created once per request.
 */
export class CurrentUser {
  static readonly providedIn: ProvidedIn = null;

  readonly name: string | null = findUser(
    inject(AuthConfig).apiKeys,
    inject(HttpRequest).header('x-api-key'),
  );

  /** The user's name; throws 401 when the request has no valid key. */
  require(): string {
    if (this.name === null) {
      throw unauthorized('Send a valid API key in the x-api-key header.');
    }
    return this.name;
  }
}

/** Middleware rejecting requests without a valid API key. */
export const requireUser: Middleware = (_context, next) => {
  inject(CurrentUser).require();
  return next();
};

function findUser(
  keys: Record<string, string>,
  key: string | undefined,
): string | null {
  if (key === undefined) {
    return null;
  }
  const given = Buffer.from(key);
  for (const [name, expected] of Object.entries(keys)) {
    const candidate = Buffer.from(expected);
    // Constant-time comparison, so response timing does not leak keys.
    if (
      candidate.length === given.length &&
      timingSafeEqual(candidate, given)
    ) {
      return name;
    }
  }
  return null;
}
