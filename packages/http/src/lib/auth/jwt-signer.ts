import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  KeyObject,
  sign,
} from 'node:crypto';

import { settings } from '@tessellation/core';

import {
  type Algorithm,
  algorithmFor,
  checkSecretLength,
  HMAC_ALGORITHMS,
  isAlgorithm,
  isHmac,
  type JsonWebKey,
  signatureHash,
  signatureKey,
  weaknessOf,
} from './jwt-keys.js';
import type { JwtClaims } from './jwt.js';

export interface JwtSignerOptions {
  /** Shared secret for HS256/384/512. */
  secret?: string | Uint8Array;
  /** Private key (PEM, JWK or KeyObject) for RS*, PS*, ES* or EdDSA. */
  privateKey?: string | JsonWebKey | KeyObject;
  /** Defaults to HS256 with a secret, or to what suits the key: RS256, ES256, ES384, ES512 or EdDSA. */
  algorithm?: Algorithm;
  /** Names the key in tokens and in `jwks`, so keys can be rotated. */
  keyId?: string;
  /** The `iss` claim. */
  issuer?: string;
  /** The `aud` claim. */
  audience?: string | readonly string[];
  /** The `typ` header, such as `at+jwt` for access tokens. Defaults to `JWT`. */
  type?: string;
  /** How long tokens are valid. Defaults to `15m`. */
  expiresIn?: settings.Duration;
}

/** Issues JSON Web Tokens with one key, made by `jwtSigner()`. */
export interface JwtSigner {
  /** A signed token with these claims, and `iat`, `exp`, `iss` and `aud` unless they are given. */
  sign: (
    claims: JwtClaims,
    options?: { expiresIn?: settings.Duration },
  ) => string;
  /** The public key as a JWKS document, for `/.well-known/jwks.json`; without keys for a secret. */
  readonly jwks: { readonly keys: readonly JsonWebKey[] };
}

interface Signing {
  readonly algorithm: Algorithm;
  readonly signature: (data: Buffer) => Buffer;
  readonly publicKeys: readonly JsonWebKey[];
}

/**
 * Issues JSON Web Tokens that `jwtAuth()`, and other services, accept.
 *
 * ```ts
 * const signer = jwtSigner({ privateKey, keyId: '2026-12', issuer: 'https://api.example.com' });
 * const token = signer.sign({ sub: user.id, roles: user.roles });
 * r.get('/.well-known/jwks.json', { handler: () => signer.jwks });
 * ```
 */
export function jwtSigner(options: JwtSignerOptions): JwtSigner {
  const { keyId, issuer, audience } = options;
  const { algorithm, signature, publicKeys } = signingOf(options);
  const lifetime = seconds(options.expiresIn ?? '15m');
  const header = encode({
    alg: algorithm,
    typ: options.type ?? 'JWT',
    ...(keyId === undefined ? {} : { kid: keyId }),
  });
  const standard = {
    ...(issuer === undefined ? {} : { iss: issuer }),
    ...(audience === undefined ? {} : { aud: audience }),
  };
  return {
    sign: (claims, { expiresIn } = {}) => {
      const issued = Math.floor(Date.now() / 1000);
      const expires =
        issued + (expiresIn === undefined ? lifetime : seconds(expiresIn));
      const payload = { ...standard, iat: issued, exp: expires, ...claims };
      const data = `${header}.${encode(payload)}`;
      return `${data}.${signature(Buffer.from(data)).toString('base64url')}`;
    },
    jwks: {
      keys: publicKeys.map((key) => ({
        ...key,
        alg: algorithm,
        use: 'sig',
        ...(keyId === undefined ? {} : { kid: keyId }),
      })),
    },
  };
}

function signingOf(options: JwtSignerOptions): Signing {
  const { secret, privateKey, algorithm } = options;
  if (algorithm !== undefined && !isAlgorithm(algorithm)) {
    throw new Error(`Unsupported JWT algorithm "${String(algorithm)}".`);
  }
  if (secret !== undefined && privateKey === undefined) {
    return signingWithSecret(Buffer.from(secret), algorithm ?? 'HS256');
  }
  if (privateKey !== undefined && secret === undefined) {
    return signingWithKey(toPrivateKey(privateKey), algorithm);
  }
  throw new Error('jwtSigner() needs one of secret or privateKey.');
}

function signingWithSecret(secret: Buffer, algorithm: Algorithm): Signing {
  if (!isHmac(algorithm)) {
    throw new Error(`JWT algorithm ${algorithm} needs a private key.`);
  }
  checkSecretLength(secret, algorithm, 'jwtSigner()');
  const { hash } = HMAC_ALGORITHMS[algorithm];
  return {
    algorithm,
    signature: (data) => createHmac(hash, secret).update(data).digest(),
    publicKeys: [],
  };
}

function signingWithKey(
  key: KeyObject,
  requested: Algorithm | undefined,
): Signing {
  const algorithm = algorithmFor(key, requested);
  const weakness = weaknessOf(key);
  if (weakness !== undefined) {
    throw new Error(`jwtSigner() refuses the private key: ${weakness}`);
  }
  const hash = signatureHash(algorithm);
  const input = signatureKey(algorithm, key);
  return {
    algorithm,
    signature: (data) => sign(hash, data, input),
    publicKeys: [{ ...createPublicKey(key).export({ format: 'jwk' }) }],
  };
}

function toPrivateKey(key: string | JsonWebKey | KeyObject): KeyObject {
  if (key instanceof KeyObject) {
    return key;
  }
  return typeof key === 'string'
    ? createPrivateKey(key)
    : createPrivateKey({ key, format: 'jwk' });
}

function seconds(duration: settings.Duration): number {
  return Math.floor(
    settings.toMilliseconds(duration, 'jwtSigner() expiresIn') / 1000,
  );
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
