import {
  inject,
  InjectionContextError,
  InjectionToken,
} from '@tessellation/core';

import { HttpError } from '../errors.js';
import { isJsonObject } from '../json.js';
import { invalidToken } from './invalid-token.js';
import { importJwk, type VerificationKey, weaknessOf } from './jwt-keys.js';

type LocalJwks = (url: string) => unknown;

export const LOCAL_JWKS = new InjectionToken<LocalJwks[]>('LOCAL_JWKS');

export class Jwks {
  private keys = new Map<string, VerificationKey>();
  private fetched = 0;
  private attempted = 0;
  private failed = false;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly url: string,
    private readonly timing: { cooldown: number; maxAge: number },
  ) {}

  async key(kid: string | undefined): Promise<VerificationKey> {
    const local = localJwks(this.url);
    if (local !== undefined) {
      return known(findKey(importKeys(local), kid));
    }

    let failure: unknown;
    if (this.needsRefresh(kid)) {
      this.pending ??= this.refresh().finally(() => {
        this.pending = undefined;
      });
      try {
        await this.pending;
      } catch (error) {
        failure = error;
      }
    }

    const key = findKey(this.keys, kid);
    if (key === undefined && failure !== undefined) {
      throw new HttpError(503, 'The signing keys could not be loaded.', {
        cause: failure,
        code: 'signing_keys_unavailable',
      });
    }
    return known(key);
  }

  private needsRefresh(kid: string | undefined): boolean {
    const now = Date.now();
    const coolingDown = now - this.attempted < this.timing.cooldown;
    const stale =
      now - this.fetched > this.timing.maxAge && !(this.failed && coolingDown);
    const unknown = kid !== undefined && !this.keys.has(kid) && !coolingDown;
    return stale || unknown;
  }

  private async refresh(): Promise<void> {
    this.attempted = Date.now();
    try {
      const response = await fetch(this.url, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(
          `The JWKS endpoint answered ${response.status} ${response.statusText}.`,
        );
      }
      this.keys = importKeys(await response.json());
      this.fetched = Date.now();
      this.failed = false;
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
}

function localJwks(url: string): unknown {
  let sources: readonly LocalJwks[] | undefined;
  try {
    sources = inject(LOCAL_JWKS, { optional: true });
  } catch (error) {
    if (!(error instanceof InjectionContextError)) {
      throw error;
    }
  }
  for (const source of sources ?? []) {
    const document = source(url);
    if (document !== undefined) {
      return document;
    }
  }
  return undefined;
}

function findKey(
  keys: ReadonlyMap<string, VerificationKey>,
  kid: string | undefined,
): VerificationKey | undefined {
  if (kid !== undefined) {
    return keys.get(kid);
  }
  return keys.size === 1 ? keys.values().next().value : undefined;
}

function known(key: VerificationKey | undefined): VerificationKey {
  if (key === undefined) {
    throw invalidToken('The token was signed with an unknown key.');
  }
  return key;
}

function importKeys(document: unknown): Map<string, VerificationKey> {
  const keys = new Map<string, VerificationKey>();
  const entries =
    isJsonObject(document) && Array.isArray(document['keys'])
      ? document['keys']
      : [];
  for (const jwk of entries) {
    if (
      !isJsonObject(jwk) ||
      (jwk['use'] !== undefined && jwk['use'] !== 'sig')
    ) {
      continue;
    }
    const kid = typeof jwk['kid'] === 'string' ? jwk['kid'] : '';
    let imported: VerificationKey;
    try {
      imported = importJwk(jwk);
      // eslint-disable-next-line tessellation/require-error-cause -- a key this runtime cannot import is skipped; a token signed with it fails as an unknown key.
    } catch {
      continue;
    }
    if (weaknessOf(imported.key) === undefined) {
      keys.set(kid, imported);
    }
  }
  return keys;
}
