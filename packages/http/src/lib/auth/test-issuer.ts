import { generateKeyPairSync, type KeyObject } from 'node:crypto';

import { provide, type Provider, settings } from '@tessellation/core';

import { LOCAL_JWKS } from './jwks.js';
import type { JsonWebKey, PublicKeyAlgorithm } from './jwt-keys.js';
import { jwtSigner } from './jwt-signer.js';
import type { JwtClaims } from './jwt.js';

export interface TestTokenOptions {
  /** The `typ` header, such as `at+jwt`. Defaults to `JWT`. */
  type?: string;
  /** How long the token is valid. Below zero, such as `-1h`, it expired that long ago. Defaults to `15m`. */
  expiresIn?: settings.Duration;
  /** Signs with a key for this algorithm. Defaults to `ES256`. */
  algorithm?: PublicKeyAlgorithm;
}

export interface TestIssuerOptions extends TestTokenOptions {
  /** The `iss` claim. Defaults to `https://id.test`. */
  issuer?: string;
  /** Where the application looks for the keys. Defaults to `/.well-known/jwks.json` under `issuer`. */
  jwksUrl?: string;
  /** The `aud` claim. Tokens have none unless it is set here or among their claims. */
  audience?: string | readonly string[];
}

/** A stand-in for an identity provider, made by `testIssuer()`. */
export interface TestIssuer {
  /** The `iss` claim of its tokens. */
  readonly url: string;
  /** Where its keys are, for `jwtAuth()`. */
  readonly jwksUrl: string;
  /** Lets `jwtAuth()` and `jwtVerifier()` find the keys without a request. Add it to the application's providers. */
  readonly provider: Provider;
  /** A signed token. Claims replace those that it would have otherwise. */
  token: (claims: JwtClaims, options?: TestTokenOptions) => string;
  /** The `authorization` header with a token, for `testClient()`. */
  bearer: (
    claims: JwtClaims,
    options?: TestTokenOptions,
  ) => { authorization: string };
  /** Signs with new keys from now on. Tokens from before stay valid, as the old keys are still published. */
  rotate: () => void;
}

/**
 * Stands in for the identity provider whose tokens `jwtAuth({ jwksUrl })`
 * accepts. It signs any token a test asks for, and the application finds its
 * keys in memory.
 *
 * ```ts
 * const issuer = testIssuer({ audience: 'notes' });
 * await using running = await createTestApplication({
 *   ...app,
 *   providers: [...app.providers, issuer.provider],
 *   config: { auth: { issuer: issuer.url, jwksUrl: issuer.jwksUrl } },
 * });
 * const ada = testClient(running, { headers: issuer.bearer({ sub: 'ada' }) });
 * ```
 */
export function testIssuer(options: TestIssuerOptions = {}): TestIssuer {
  const { issuer: url = 'https://id.test', audience, ...defaults } = options;
  const { jwksUrl = `${url.replace(/\/$/, '')}/.well-known/jwks.json` } =
    options;
  const keys = new TestKeys();

  const token: TestIssuer['token'] = (claims, tokenOptions) => {
    const { type, expiresIn, algorithm } = { ...defaults, ...tokenOptions };
    const signer = jwtSigner({
      ...keys.for(algorithm ?? 'ES256'),
      issuer: url,
      ...(audience === undefined ? {} : { audience }),
      ...(type === undefined ? {} : { type }),
    });
    return signer.sign({ ...lifetime(expiresIn ?? '15m'), ...claims });
  };

  return {
    url,
    jwksUrl,
    provider: provide(LOCAL_JWKS, {
      multi: true,
      useValue: (asked) => {
        if (asked === jwksUrl) {
          return keys.published();
        }
        if (asked.startsWith(url)) {
          throw new Error(
            `testIssuer() has no keys at ${asked}, only at ${jwksUrl}. Pass the address that the application uses: testIssuer({ jwksUrl }).`,
          );
        }
        return undefined;
      },
    }),
    token,
    bearer: (claims, tokenOptions) => ({
      authorization: `Bearer ${token(claims, tokenOptions)}`,
    }),
    rotate: () => keys.rotate(),
  };
}

interface TestKey {
  readonly algorithm: PublicKeyAlgorithm;
  readonly keyId: string;
  readonly privateKey: KeyObject;
}

class TestKeys {
  private readonly all: TestKey[] = [];
  private readonly current = new Map<PublicKeyAlgorithm, TestKey>();

  for(algorithm: PublicKeyAlgorithm): TestKey {
    let key = this.current.get(algorithm);
    if (key === undefined) {
      key = {
        algorithm,
        keyId: `test-${this.all.length + 1}`,
        privateKey: privateKeyFor(algorithm),
      };
      this.all.push(key);
      this.current.set(algorithm, key);
    }
    return key;
  }

  rotate(): void {
    this.current.clear();
  }

  published(): { keys: JsonWebKey[] } {
    return { keys: this.all.flatMap((key) => jwtSigner(key).jwks.keys) };
  }
}

function privateKeyFor(algorithm: PublicKeyAlgorithm): KeyObject {
  switch (algorithm) {
    case 'ES256':
      return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    case 'ES384':
      return generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey;
    case 'ES512':
      return generateKeyPairSync('ec', { namedCurve: 'P-521' }).privateKey;
    case 'EdDSA':
      return generateKeyPairSync('ed25519').privateKey;
    case 'PS256':
    case 'PS384':
    case 'PS512':
    case 'RS256':
    case 'RS384':
    case 'RS512':
      return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  }
}

function lifetime(expiresIn: settings.Duration): { iat: number; exp: number } {
  const text = String(expiresIn);
  const past = text.startsWith('-');
  const ms = settings.toMilliseconds(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- toMilliseconds() refuses text that is no duration.
    (past ? text.slice(1) : text) as settings.Duration,
    'testIssuer() expiresIn',
  );
  const now = Math.floor(Date.now() / 1000);
  const exp = now + Math.floor((past ? -ms : ms) / 1000);
  return { iat: Math.min(now, exp), exp };
}
