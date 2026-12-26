import type { settings } from '@tessellation/core';
import type { SessionPrincipal } from '@tessellation/http';

import type { AccountDatabase } from '../store.js';

/** Who the requests made with a key are from. */
export type ApiKeyOwner = Partial<SessionPrincipal>;

/** Options of `defineApiKeys()`. */
export interface ApiKeyOptions<Scope extends string> {
  /** The database `apiKeyTable` is in, such as `() => inject(Database)`. */
  database: () => AccountDatabase;
  /**
   * What every key starts with, so that people and secret scanners recognise
   * one: `harbour` makes keys such as `harbour_8Kd...`. Letters and digits.
   */
  prefix: string;
  /**
   * Finds the owner of a key, on every request that has one, for the roles
   * and claims the owner has now. Undefined refuses the key, as for a user
   * who was deleted or blocked.
   */
  owner: (
    ownerId: string,
  ) => ApiKeyOwner | undefined | Promise<ApiKeyOwner | undefined>;
  /**
   * What a key can be allowed to do, such as `orders:read`. Whoever makes a
   * key picks some, and `accept()` asks for them.
   */
  scopes?: readonly Scope[];
  /** How long a key works at most, which is also the default. Unlimited unless set. */
  maxAge?: settings.Duration;
  /** How many keys one owner can have. Defaults to 100. */
  limit?: number;
  /** The strategy's name, for OpenAPI and `principal().strategy`. Defaults to `apiKey`. */
  name?: string;
  /** The header with the key. Defaults to `x-api-key`. */
  header?: string;
}
