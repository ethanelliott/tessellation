import { inject } from '@tessellation/core';
import { apiKeyAuth, type AuthStrategy } from '@tessellation/http';

import { AuthConfig } from './config.ts';

/**
 * API keys from the `auth` config section, by user name. Clients send them
 * in the `x-api-key` header; keys are compared in constant time.
 *
 * Swap in `jwtAuth({ jwksUrl })` for an OIDC provider, or write your own
 * `AuthStrategy`: the rest of the app only sees `requirePrincipal()`.
 */
export function apiKeys(): AuthStrategy {
  return apiKeyAuth({ keys: inject(AuthConfig).apiKeys });
}
