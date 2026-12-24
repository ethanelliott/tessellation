import {
  constants,
  createPublicKey,
  KeyObject,
  verify,
  type VerifyKeyObjectInput,
} from 'node:crypto';

import { invalidToken } from './invalid-token.js';

/** A JSON Web Key, as found in JWKS documents. */
export type JsonWebKey = Readonly<Record<string, unknown>>;

export type HmacAlgorithm = 'HS256' | 'HS384' | 'HS512';

export type PublicKeyAlgorithm =
  | 'EdDSA'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'RS256'
  | 'RS384'
  | 'RS512';

export type Algorithm = HmacAlgorithm | PublicKeyAlgorithm;

type KeyKind = 'ec' | 'ed' | 'rsa-pss' | 'rsa';

interface PublicKeyAlgorithmSpec {
  readonly kind: KeyKind;
  readonly hash: string | null;
  readonly curve?: string;
}

export const HMAC_ALGORITHMS: Readonly<
  Record<HmacAlgorithm, { hash: string; keyBytes: number }>
> = {
  HS256: { hash: 'sha256', keyBytes: 32 },
  HS384: { hash: 'sha384', keyBytes: 48 },
  HS512: { hash: 'sha512', keyBytes: 64 },
};

const PUBLIC_KEY_ALGORITHMS: Readonly<
  Record<PublicKeyAlgorithm, PublicKeyAlgorithmSpec>
> = {
  RS256: { kind: 'rsa', hash: 'sha256' },
  RS384: { kind: 'rsa', hash: 'sha384' },
  RS512: { kind: 'rsa', hash: 'sha512' },
  PS256: { kind: 'rsa-pss', hash: 'sha256' },
  PS384: { kind: 'rsa-pss', hash: 'sha384' },
  PS512: { kind: 'rsa-pss', hash: 'sha512' },
  ES256: { kind: 'ec', hash: 'sha256', curve: 'prime256v1' },
  ES384: { kind: 'ec', hash: 'sha384', curve: 'secp384r1' },
  ES512: { kind: 'ec', hash: 'sha512', curve: 'secp521r1' },
  EdDSA: { kind: 'ed', hash: null },
};

const CURVE_ALGORITHMS: Readonly<Record<string, PublicKeyAlgorithm>> = {
  prime256v1: 'ES256',
  secp384r1: 'ES384',
  secp521r1: 'ES512',
};

const MIN_RSA_BITS = 2048;

export interface VerificationKey {
  readonly key: KeyObject;
  readonly algorithm: string | undefined;
}

export function isAlgorithm(value: string): value is Algorithm {
  return (
    Object.hasOwn(HMAC_ALGORITHMS, value) ||
    Object.hasOwn(PUBLIC_KEY_ALGORITHMS, value)
  );
}

export function isHmac(algorithm: Algorithm): algorithm is HmacAlgorithm {
  return Object.hasOwn(HMAC_ALGORITHMS, algorithm);
}

export function checkSecretLength(
  secret: Buffer,
  algorithm: HmacAlgorithm,
  caller: string,
): void {
  const bytes = HMAC_ALGORITHMS[algorithm].keyBytes;
  if (secret.byteLength < bytes) {
    throw new Error(
      `${caller} needs a secret of at least ${bytes} bytes for ${algorithm}; this one has ${secret.byteLength}.`,
    );
  }
}

export function algorithmFor(
  key: KeyObject,
  requested: Algorithm | undefined,
): PublicKeyAlgorithm {
  const algorithm = requested ?? suitedTo(key);
  if (
    algorithm === undefined ||
    isHmac(algorithm) ||
    !keyMatches(key, PUBLIC_KEY_ALGORITHMS[algorithm])
  ) {
    throw new Error(
      `JWT algorithm ${algorithm ?? 'unknown'} does not match the private key.`,
    );
  }
  return algorithm;
}

function suitedTo(key: KeyObject): PublicKeyAlgorithm | undefined {
  switch (key.asymmetricKeyType) {
    case 'rsa':
      return 'RS256';
    case 'rsa-pss':
      return 'PS256';
    case 'ed25519':
    case 'ed448':
      return 'EdDSA';
    case 'ec':
      return CURVE_ALGORITHMS[key.asymmetricKeyDetails?.namedCurve ?? ''];
    default:
      return undefined;
  }
}

export function signatureHash(algorithm: PublicKeyAlgorithm): string | null {
  return PUBLIC_KEY_ALGORITHMS[algorithm].hash;
}

export function signatureKey(
  algorithm: PublicKeyAlgorithm,
  key: KeyObject,
): KeyObject | VerifyKeyObjectInput {
  return verifyKey(key, PUBLIC_KEY_ALGORITHMS[algorithm].kind);
}

export function toKey(key: string | JsonWebKey | KeyObject): VerificationKey {
  const imported =
    typeof key === 'string' || key instanceof KeyObject
      ? {
          key: key instanceof KeyObject ? key : createPublicKey(key),
          algorithm: undefined,
        }
      : importJwk(key);
  const weakness = weaknessOf(imported.key);
  if (weakness !== undefined) {
    throw new Error(`jwtAuth() refuses the public key: ${weakness}`);
  }
  return imported;
}

export function importJwk(jwk: JsonWebKey): VerificationKey {
  return {
    key: createPublicKey({ key: jwk, format: 'jwk' }),
    algorithm: typeof jwk['alg'] === 'string' ? jwk['alg'] : undefined,
  };
}

export function weaknessOf(key: KeyObject): string | undefined {
  const type = key.asymmetricKeyType;
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if ((type === 'rsa' || type === 'rsa-pss') && bits < MIN_RSA_BITS) {
    return `an RSA key needs at least ${MIN_RSA_BITS} bits; this one has ${bits}.`;
  }
  return undefined;
}

export function verifySignature(
  algorithm: PublicKeyAlgorithm,
  { key, algorithm: declared }: VerificationKey,
  { data, signature }: { data: Buffer; signature: Buffer },
): boolean {
  const spec = PUBLIC_KEY_ALGORITHMS[algorithm];
  if (
    (declared !== undefined && declared !== algorithm) ||
    !keyMatches(key, spec)
  ) {
    throw invalidToken('The token algorithm does not match the key.');
  }
  return verify(spec.hash, data, verifyKey(key, spec.kind), signature);
}

function verifyKey(
  key: KeyObject,
  kind: KeyKind,
): KeyObject | VerifyKeyObjectInput {
  switch (kind) {
    case 'rsa-pss':
      return {
        key,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
      };
    case 'ec':
      return { key, dsaEncoding: 'ieee-p1363' };
    case 'ed':
    case 'rsa':
      return key;
  }
}

function keyMatches(key: KeyObject, spec: PublicKeyAlgorithmSpec): boolean {
  const type = key.asymmetricKeyType;
  switch (spec.kind) {
    case 'rsa':
    case 'rsa-pss':
      return type === 'rsa' || type === 'rsa-pss';
    case 'ec':
      return (
        type === 'ec' && key.asymmetricKeyDetails?.namedCurve === spec.curve
      );
    case 'ed':
      return type === 'ed25519' || type === 'ed448';
  }
}
