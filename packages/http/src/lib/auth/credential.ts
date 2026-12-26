import { settings } from '@tessellation/core';

import { forbidden } from '../errors.js';
import { type Principal, principal } from './strategy.js';

const CREDENTIALS = new WeakMap<Principal, settings.Secret>();

/**
 * Makes `credential()` return what a strategy authenticated the request with.
 * `jwtAuth()` does it for its tokens; use it in a strategy of your own whose
 * credentials other services take too. It is kept beside the principal, not
 * in it, so nothing that logs or returns a principal shows it.
 *
 * ```ts
 * authenticate: async (request) => {
 *   const token = request.cookie('access_token');
 *   return token === undefined
 *     ? undefined
 *     : withCredential(await principalOf(token), token);
 * };
 * ```
 */
export function withCredential(
  identified: Principal,
  secret: string,
): Principal {
  const own = { ...identified };
  CREDENTIALS.set(own, new settings.Secret(secret));
  return own;
}

/**
 * The token that authenticated the current request, to call another service
 * for the same user. Throws 401 when the request is not authenticated, and
 * 403 when its credentials are not for passing on, such as a session or an
 * API key. With `{ optional: true }` it returns `undefined` in both cases.
 *
 * ```ts
 * provideHttpClient(Weather, {
 *   baseUrl: 'https://weather.internal',
 *   headers: () => ({ authorization: `Bearer ${credential().reveal()}` }),
 * });
 * ```
 */
export function credential(options: {
  optional: true;
}): settings.Secret | undefined;
export function credential(options?: { optional?: false }): settings.Secret;
export function credential(options?: {
  optional?: boolean;
}): settings.Secret | undefined {
  if (options?.optional === true) {
    const current = principal({ optional: true });
    return current === undefined ? undefined : CREDENTIALS.get(current);
  }
  const current = principal();
  const found = CREDENTIALS.get(current);
  if (found === undefined) {
    throw forbidden('This needs a token that can be passed on.', {
      code: 'credential_not_forwardable',
    });
  }
  return found;
}
