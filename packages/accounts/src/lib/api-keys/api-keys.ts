import { audit, settings } from '@tessellation/core';
import {
  badRequest,
  conflict,
  notFound,
  type SessionPrincipal,
} from '@tessellation/http';
import type { Repository, SqlQuery } from '@tessellation/orm';

import type { ApiKeyOptions } from './options.js';
import { hashOf, hintOf, looksLikeKey, newKey } from './secret.js';
import { apiKeyTable, type StoredApiKey } from './table.js';

/** What is known about a key. The key itself is shown only once, by `create()`. */
export interface ApiKey<Scope extends string = string> {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  /** The last characters of the key, to tell keys apart. */
  readonly hint: string;
  readonly scopes: readonly Scope[];
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  /** When it was last used, to the minute. */
  readonly lastUsedAt: Date | null;
}

/** What `ApiKeys.create()` makes a key of. */
export interface NewApiKey<Scope extends string = string> {
  /** What its owner calls it. */
  name: string;
  /** What it may do. Nothing by default, which is enough for `accept()` without scopes. */
  scopes?: readonly Scope[];
  /** When it stops working. Defaults to `maxAge` from now. */
  expiresAt?: Date | undefined;
}

const DEFAULT_LIMIT = 100;
const USED_EVERY_MS = 60_000;

/** Makes, lists and revokes the keys that users give their own programs. */
export class ApiKeys<Scope extends string = string> {
  private readonly scopes: ReadonlySet<string>;
  private readonly limit: number;
  private readonly maxAgeMs: number | undefined;

  constructor(private readonly options: ApiKeyOptions<Scope>) {
    this.scopes = new Set(options.scopes);
    this.limit = options.limit ?? DEFAULT_LIMIT;
    this.maxAgeMs =
      options.maxAge === undefined
        ? undefined
        : settings.toMilliseconds(options.maxAge, 'defineApiKeys() maxAge');
  }

  /**
   * Makes a key and returns it. Show it to its owner now: only a hash is
   * kept, so nobody can see it again.
   */
  async create(
    ownerId: string,
    { name, scopes = [], expiresAt }: NewApiKey<Scope>,
  ): Promise<ApiKey<Scope> & { readonly key: string }> {
    const expires = this.expiry(expiresAt);
    this.checkScopes(scopes);
    if ((await this.rows().count({ ownerId })) >= this.limit) {
      throw conflict(
        `There are ${this.limit} keys already. Revoke one first.`,
        {
          code: 'too_many_api_keys',
        },
      );
    }
    const key = newKey(this.options.prefix);
    const stored = await this.rows().insert({
      ownerId,
      name,
      hash: hashOf(key),
      hint: hintOf(key),
      scopes: [...new Set(scopes)],
      expiresAt: expires,
    });
    await audit('api-key.created', {
      target: { type: 'api-key', id: stored.id },
      details: { ownerId, name, scopes: stored.scopes },
    });
    return { ...this.shown(stored), key };
  }

  /** The keys of an owner, the newest first, with those that expired. */
  async list(ownerId: string): Promise<ApiKey<Scope>[]> {
    const stored = await this.rows().find({
      where: { ownerId },
      orderBy: { createdAt: 'desc', id: 'asc' },
    });
    return stored.map((key) => this.shown(key));
  }

  /** Ends one key of an owner at once. Throws a 404 when the owner has no such key. */
  async revoke(ownerId: string, id: string): Promise<void> {
    if ((await this.rows().delete({ id, ownerId })) === 0) {
      throw notFound('There is no such API key.');
    }
    await audit('api-key.revoked', {
      target: { type: 'api-key', id },
      details: { ownerId },
    });
  }

  /** Ends every key of an owner, and says how many there were. */
  async revokeAll(ownerId: string): Promise<number> {
    const count = await this.rows().delete({ ownerId });
    if (count > 0) {
      await audit('api-key.all-revoked', {
        target: { type: 'api-key-owner', id: ownerId },
        details: { count },
      });
    }
    return count;
  }

  /** Who a key belongs to, or undefined if it doesn't work. Notes that it was used. */
  async identify(key: string): Promise<SessionPrincipal | undefined> {
    if (!looksLikeKey(this.options.prefix, key)) {
      return undefined;
    }
    const stored = await this.rows().findOne({ where: { hash: hashOf(key) } });
    if (stored === undefined || hasExpired(stored)) {
      return undefined;
    }
    const owner = await this.options.owner(stored.ownerId);
    if (owner === undefined) {
      return undefined;
    }
    await this.markUsed(stored);
    const { id, name, scopes } = this.shown(stored);
    return {
      id: owner.id ?? stored.ownerId,
      roles: owner.roles ?? [],
      claims: { ...owner.claims, apiKey: { id, name, scopes } },
    };
  }

  private async markUsed({ id, lastUsedAt }: StoredApiKey): Promise<void> {
    const now = Date.now();
    if (lastUsedAt === null || now - lastUsedAt.getTime() >= USED_EVERY_MS) {
      await this.rows().update({ id }, { lastUsedAt: new Date(now) });
    }
  }

  private expiry(asked: Date | undefined): Date | null {
    const now = Date.now();
    const latest =
      this.maxAgeMs === undefined ? undefined : new Date(now + this.maxAgeMs);
    if (asked === undefined) {
      return latest ?? null;
    }
    if (Number.isNaN(asked.getTime()) || asked.getTime() <= now) {
      throw badRequest('The key would have expired already.', {
        code: 'invalid_expiry',
      });
    }
    if (latest !== undefined && asked > latest) {
      throw badRequest(
        `A key can work until ${latest.toISOString()} at most.`,
        {
          code: 'invalid_expiry',
        },
      );
    }
    return asked;
  }

  private checkScopes(scopes: readonly string[]): void {
    const unknown = scopes.find((scope) => !this.scopes.has(scope));
    if (unknown !== undefined) {
      throw badRequest(`There is no scope ${JSON.stringify(unknown)}.`, {
        code: 'unknown_scope',
      });
    }
  }

  private shown(stored: StoredApiKey): ApiKey<Scope> {
    const { id, ownerId, name, hint, createdAt, expiresAt, lastUsedAt } =
      stored;
    return {
      id,
      ownerId,
      name,
      hint,
      scopes: stored.scopes.filter((scope) => this.isScope(scope)),
      createdAt,
      expiresAt,
      lastUsedAt,
    };
  }

  private isScope(scope: string): scope is Scope {
    return this.scopes.has(scope);
  }

  private rows(): Repository<typeof apiKeyTable, SqlQuery> {
    return this.options.database().from(apiKeyTable);
  }
}

function hasExpired({ expiresAt }: StoredApiKey): boolean {
  return expiresAt !== null && expiresAt.getTime() <= Date.now();
}
