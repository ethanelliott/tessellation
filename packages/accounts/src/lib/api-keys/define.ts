import { inject, InjectionToken } from '@tessellation/core';
import {
  acceptAuth,
  apiKeyAuth,
  type AuthStrategy,
  documentErrors,
  forbidden,
  type Middleware,
  principal,
} from '@tessellation/http';

import { ApiKeys } from './api-keys.js';
import type { ApiKeyOptions } from './options.js';

const PREFIX = /^[a-z\d]{1,32}$/i;

/** API keys to `inject()`, made by `defineApiKeys()`. */
export class ApiKeysToken<Scope extends string = string> extends InjectionToken<
  ApiKeys<Scope>
> {
  /** What a key can be allowed to do. */
  readonly scopes: readonly Scope[];
  private readonly strategy: string;
  private readonly header: string | undefined;

  constructor(options: ApiKeyOptions<Scope>) {
    super('ApiKeys', { factory: () => new ApiKeys(options) });
    if (!PREFIX.test(options.prefix)) {
      throw new Error(
        `defineApiKeys() takes a prefix of 1 to 32 letters and digits, not ${JSON.stringify(options.prefix)}.`,
      );
    }
    this.scopes = options.scopes ?? [];
    this.strategy = options.name ?? 'apiKey';
    this.header = options.header;
  }

  /** The strategy that recognises the keys, to list in `provideAuth()`. */
  auth(): AuthStrategy {
    const name = this.strategy;
    return apiKeyAuth({
      name,
      optIn: true,
      ...(this.header === undefined ? {} : { header: this.header }),
      keys: async (key) => {
        const found = await inject(this).identify(key);
        return found === undefined ? undefined : { ...found, strategy: name };
      },
    });
  }

  /**
   * Middleware that lets keys use the routes it is on, if they have every one
   * of `scopes`. Without it a route refuses all keys. Whoever signed in
   * another way needs no scopes, and it doesn't ask for anyone to be signed
   * in: `authenticated()` does.
   */
  accept(...scopes: Scope[]): Middleware {
    const check: Middleware = async (_context, next) => {
      const current = principal({ optional: true });
      if (current?.strategy === this.strategy) {
        checkScopes(current.claims['apiKey'], scopes);
      }
      return next();
    };
    return acceptAuth(
      this.strategy,
      scopes.length === 0
        ? check
        : documentErrors(check, {
            403: `The API key needs the scope${scopes.length === 1 ? '' : 's'} ${scopes.join(', ')}.`,
          }),
    );
  }
}

function checkScopes(apiKey: unknown, needed: readonly string[]): void {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- identify() puts it in the claims of every key's principal.
  const { scopes } = apiKey as { readonly scopes: readonly string[] };
  const missing = needed.filter((scope) => !scopes.includes(scope));
  if (missing.length > 0) {
    throw forbidden(`The API key lacks ${missing.join(', ')}.`, {
      code: 'missing_scope',
    });
  }
}

/**
 * Defines API keys that users make for their own programs, kept hashed in
 * `apiKeyTable`. List `auth()` in `provideAuth()`, put `accept()` on the
 * routes that keys may use, and offer making and revoking them with
 * `apiKeyRoutes()`.
 *
 * ```ts
 * export const Keys = defineApiKeys({
 *   database: () => inject(Database),
 *   prefix: 'harbour',
 *   scopes: ['orders:read', 'orders:write'],
 *   owner: async (id) => {
 *     const user = await inject(Database).from(users).findOne({ where: { id } });
 *     return user && { roles: [user.role] };
 *   },
 * });
 *
 * provideAuth(sessionAuth(), Keys.auth());
 * r.get('/orders', { middleware: [authenticated(), Keys.accept('orders:read')], handler });
 * ```
 */
export function defineApiKeys<const Scope extends string = never>(
  options: ApiKeyOptions<Scope>,
): ApiKeysToken<Scope> {
  return new ApiKeysToken(options);
}
