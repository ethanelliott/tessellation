import { createHash, timingSafeEqual } from 'node:crypto';

import { unauthorized } from '../errors.js';
import type { AuthStrategy, Principal } from './strategy.js';

export interface ApiKeyAuthOptions {
  /** Strategy name, used in OpenAPI. Defaults to `apiKey`. */
  name?: string;
  /** Header carrying the key. Defaults to `x-api-key`. */
  header?: string;
  /**
   * Valid keys by principal id, or a function looking a key up (for keys in
   * a database). Keys in a record are compared in constant time.
   */
  keys:
    | Readonly<Record<string, string>>
    | ((key: string) => Principal | undefined | Promise<Principal | undefined>);
  /** Roles per principal id, for keys given as a record. */
  roles?: Readonly<Record<string, readonly string[]>>;
}

/** Authenticates requests by an API key in a header. */
export function apiKeyAuth(options: ApiKeyAuthOptions): AuthStrategy {
  const name = options.name ?? 'apiKey';
  const header = (options.header ?? 'x-api-key').toLowerCase();
  const { keys } = options;

  // Compare digests so neither the key nor its length leaks through timing.
  const digests =
    typeof keys === 'function'
      ? []
      : Object.entries(keys).map(([id, key]) => ({ id, digest: digest(key) }));

  return {
    name,
    scheme: { type: 'apiKey', in: 'header', name: header },
    async authenticate(request) {
      const key = request.headers[header];
      if (key === undefined || key === '') {
        return undefined;
      }

      if (typeof keys === 'function') {
        const found = await keys(key);
        if (found === undefined) {
          throw unauthorized('The API key is not valid.', {
            code: 'invalid_api_key',
          });
        }
        return found;
      }

      const given = digest(key);
      let match: string | undefined;
      for (const entry of digests) {
        if (timingSafeEqual(entry.digest, given)) {
          match ??= entry.id;
        }
      }
      if (match === undefined) {
        throw unauthorized('The API key is not valid.', {
          code: 'invalid_api_key',
        });
      }
      return {
        id: match,
        strategy: name,
        roles: options.roles?.[match] ?? [],
        claims: {},
      };
    },
  };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
