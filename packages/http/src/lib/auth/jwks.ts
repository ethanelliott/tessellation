import { createPublicKey, type KeyObject } from 'node:crypto';

import { HttpError } from '../errors.js';
import { isJsonObject } from '../json.js';
import { invalidToken } from './invalid-token.js';

/** A cached JWKS document, refreshed on rotation and when stale. */
export class Jwks {
  private keys = new Map<string, KeyObject>();
  private fetched = 0;
  private attempted = 0;
  private failed = false;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly url: string,
    private readonly timing: { cooldown: number; maxAge: number },
  ) {}

  async key(kid: string | undefined): Promise<KeyObject> {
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

    const key = this.find(kid);
    if (key === undefined) {
      if (failure !== undefined) {
        throw new HttpError(503, 'The signing keys could not be loaded.', {
          cause: failure,
          code: 'signing_keys_unavailable',
        });
      }
      throw invalidToken('The token was signed with an unknown key.');
    }
    return key;
  }

  private needsRefresh(kid: string | undefined): boolean {
    const now = Date.now();
    const coolingDown = now - this.attempted < this.timing.cooldown;
    const stale =
      now - this.fetched > this.timing.maxAge && !(this.failed && coolingDown);
    const unknown = kid !== undefined && !this.keys.has(kid) && !coolingDown;
    return stale || unknown;
  }

  private find(kid: string | undefined): KeyObject | undefined {
    if (kid !== undefined) {
      return this.keys.get(kid);
    }
    return this.keys.size === 1 ? this.keys.values().next().value : undefined;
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

/** The signing keys of a JWKS document, by key id. */
function importKeys(document: unknown): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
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
    try {
      keys.set(kid, createPublicKey({ key: jwk, format: 'jwk' }));
      // eslint-disable-next-line tessellation/require-error-cause -- a key this runtime cannot import is skipped; a token signed with it fails as an unknown key.
    } catch {
      continue;
    }
  }
  return keys;
}
