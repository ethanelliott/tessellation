import {
  constants,
  createHmac,
  createPublicKey,
  KeyObject,
  timingSafeEqual,
  verify,
  type VerifyKeyObjectInput,
} from 'node:crypto';

import { isJsonObject } from '../json.js';
import { invalidToken } from './invalid-token.js';
import { Jwks } from './jwks.js';
import type { AuthStrategy, Principal } from './strategy.js';

/** A JSON Web Key, as found in JWKS documents. */
export type JsonWebKey = Readonly<Record<string, unknown>>;

type HmacAlgorithm = 'HS256' | 'HS384' | 'HS512';

type PublicKeyAlgorithm =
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

type Algorithm = HmacAlgorithm | PublicKeyAlgorithm;

type KeyKind = 'ec' | 'ed' | 'rsa-pss' | 'rsa';

const HMAC_ALGORITHMS: Readonly<
  Record<HmacAlgorithm, { hash: string; keyBytes: number }>
> = {
  HS256: { hash: 'sha256', keyBytes: 32 },
  HS384: { hash: 'sha384', keyBytes: 48 },
  HS512: { hash: 'sha512', keyBytes: 64 },
};

const PUBLIC_KEY_ALGORITHMS: Readonly<
  Record<PublicKeyAlgorithm, { kind: KeyKind; hash: string | null }>
> = {
  RS256: { kind: 'rsa', hash: 'sha256' },
  RS384: { kind: 'rsa', hash: 'sha384' },
  RS512: { kind: 'rsa', hash: 'sha512' },
  PS256: { kind: 'rsa-pss', hash: 'sha256' },
  PS384: { kind: 'rsa-pss', hash: 'sha384' },
  PS512: { kind: 'rsa-pss', hash: 'sha512' },
  ES256: { kind: 'ec', hash: 'sha256' },
  ES384: { kind: 'ec', hash: 'sha384' },
  ES512: { kind: 'ec', hash: 'sha512' },
  EdDSA: { kind: 'ed', hash: null },
};

export type JwtClaims = Readonly<Record<string, unknown>>;

export interface JwtAuthOptions {
  /** Strategy name, used in OpenAPI. Defaults to `bearer`. */
  name?: string;
  /** Shared secret for HS256/384/512. */
  secret?: string | Uint8Array;
  /** Public key (PEM, JWK or KeyObject) for RS*, PS*, ES* or EdDSA. */
  publicKey?: string | JsonWebKey | KeyObject;
  /** A JWKS endpoint; keys are cached and refreshed on rotation. */
  jwksUrl?: string;
  /** Minimum milliseconds between JWKS fetches for unknown key ids. Defaults to 30s. */
  jwksCooldown?: number;
  /** Milliseconds fetched JWKS keys are used before refetching. Defaults to 10m. */
  jwksMaxAge?: number;
  /** Accepted algorithms. Defaults to HS256 with a secret, otherwise RS256, PS256, ES256 and EdDSA. */
  algorithms?: readonly Algorithm[];
  /** Required `iss`, one of these values. */
  issuer?: string | readonly string[];
  /** Required `aud`, at least one of these values. */
  audience?: string | readonly string[];
  /** Allowed clock skew for `exp`/`nbf`, in milliseconds. Defaults to 5 seconds. */
  clockTolerance?: number;
  /** Turns verified claims into a principal. Defaults to `sub` and `roles` or `scope`. */
  principal?: (claims: JwtClaims) => Omit<Principal, 'strategy'>;
}

/** Where signature keys come from: a shared secret, a public key or a JWKS endpoint. */
type KeySource =
  | { readonly kind: 'jwks'; readonly jwks: Jwks }
  | { readonly kind: 'public'; readonly key: KeyObject }
  | { readonly kind: 'secret'; readonly secret: Buffer };

interface Verifier {
  readonly algorithms: ReadonlySet<Algorithm>;
  readonly keys: KeySource;
  readonly issuers: readonly string[] | undefined;
  readonly audiences: readonly string[] | undefined;
  readonly tolerance: number;
}

interface SignedToken {
  readonly algorithm: Algorithm;
  readonly keyId: string | undefined;
  readonly data: Buffer;
  readonly signature: Buffer;
  readonly encodedPayload: string;
}

/** Authenticates `Authorization: Bearer <JWT>` requests. */
export function jwtAuth(options: JwtAuthOptions): AuthStrategy {
  const name = options.name ?? 'bearer';
  const verifier = createVerifier(options);
  const toPrincipal = options.principal ?? defaultPrincipal;

  return {
    name,
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    async authenticate(request) {
      const token = bearerToken(request.headers['authorization']);
      if (token === undefined) {
        return undefined;
      }
      const claims = await verifyToken(token, verifier);
      return { ...toPrincipal(claims), strategy: name };
    },
  };
}

function createVerifier(options: JwtAuthOptions): Verifier {
  const keys = keySource(options);
  const algorithms = acceptedAlgorithms(options, keys);
  checkJwksTiming(options);
  return {
    algorithms,
    keys,
    issuers: toList(options.issuer),
    audiences: toList(options.audience),
    tolerance: options.clockTolerance ?? 5000,
  };
}

function keySource(options: JwtAuthOptions): KeySource {
  const { secret, publicKey, jwksUrl } = options;
  const sources = [secret, publicKey, jwksUrl].filter((s) => s !== undefined);
  if (sources.length !== 1) {
    throw new Error(
      'jwtAuth() needs exactly one of secret, publicKey or jwksUrl.',
    );
  }
  if (secret !== undefined) {
    return { kind: 'secret', secret: Buffer.from(secret) };
  }
  if (publicKey !== undefined) {
    return { kind: 'public', key: toKey(publicKey) };
  }
  return {
    kind: 'jwks',
    jwks: new Jwks(jwksUrl ?? '', {
      cooldown: options.jwksCooldown ?? 30_000,
      maxAge: options.jwksMaxAge ?? 10 * 60_000,
    }),
  };
}

function acceptedAlgorithms(
  options: JwtAuthOptions,
  keys: KeySource,
): ReadonlySet<Algorithm> {
  const usesSecret = keys.kind === 'secret';
  const requested: readonly string[] =
    options.algorithms ??
    (usesSecret ? ['HS256'] : ['RS256', 'PS256', 'ES256', 'EdDSA']);
  const algorithms = new Set<Algorithm>();
  for (const algorithm of requested) {
    if (!isAlgorithm(algorithm)) {
      throw new Error(`Unsupported JWT algorithm "${algorithm}".`);
    }
    if (isHmac(algorithm) !== usesSecret) {
      throw new Error(
        `JWT algorithm ${algorithm} ${isHmac(algorithm) ? 'needs a secret' : 'needs a public key'}.`,
      );
    }
    if (keys.kind === 'secret') {
      checkSecretLength(keys.secret, algorithm);
    }
    algorithms.add(algorithm);
  }
  return algorithms;
}

function checkSecretLength(secret: Buffer, algorithm: Algorithm): void {
  if (!isHmac(algorithm)) {
    return;
  }
  const bytes = HMAC_ALGORITHMS[algorithm].keyBytes;
  if (secret.byteLength < bytes) {
    throw new Error(
      `jwtAuth() needs a secret of at least ${bytes} bytes for ${algorithm}; this one has ${secret.byteLength}.`,
    );
  }
}

function checkJwksTiming(options: JwtAuthOptions): void {
  for (const option of ['jwksCooldown', 'jwksMaxAge'] as const) {
    const value = options[option];
    if (value === undefined) {
      continue;
    }
    if (options.jwksUrl === undefined) {
      throw new Error(`jwtAuth() only uses ${option} with jwksUrl.`);
    }
    if (Number.isNaN(value) || value < 0) {
      throw new Error(
        `jwtAuth() needs ${option} to be 0 or more milliseconds, not ${value}.`,
      );
    }
  }
}

function isAlgorithm(value: string): value is Algorithm {
  return (
    Object.hasOwn(HMAC_ALGORITHMS, value) ||
    Object.hasOwn(PUBLIC_KEY_ALGORITHMS, value)
  );
}

function isHmac(algorithm: Algorithm): algorithm is HmacAlgorithm {
  return Object.hasOwn(HMAC_ALGORITHMS, algorithm);
}

function bearerToken(authorization: string | undefined): string | undefined {
  if (authorization === undefined || !/^bearer\s/i.test(authorization)) {
    return undefined;
  }
  return authorization.slice(7).trim();
}

async function verifyToken(
  token: string,
  verifier: Verifier,
): Promise<JwtClaims> {
  const signed = parseToken(token, verifier.algorithms);
  if (!(await signatureValid(signed, verifier.keys))) {
    throw invalidToken('The token signature is not valid.');
  }
  const claims = decodeJson(signed.encodedPayload);
  checkTimes(claims, verifier.tolerance);
  checkIssuer(claims, verifier.issuers);
  checkAudience(claims, verifier.audiences);
  return claims;
}

function parseToken(
  token: string,
  algorithms: ReadonlySet<Algorithm>,
): SignedToken {
  const parts = token.split('.');
  if (!isTriple(parts)) {
    throw invalidToken('The token is malformed.');
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodeJson(encodedHeader);
  if (header['crit'] !== undefined) {
    throw invalidToken(
      'The token uses critical extensions that are not supported.',
    );
  }
  const algorithm = header['alg'];
  if (
    typeof algorithm !== 'string' ||
    !isAlgorithm(algorithm) ||
    !algorithms.has(algorithm)
  ) {
    throw invalidToken('The token algorithm is not accepted.');
  }
  const keyId = header['kid'];
  return {
    algorithm,
    keyId: typeof keyId === 'string' ? keyId : undefined,
    data: Buffer.from(`${encodedHeader}.${encodedPayload}`),
    signature: Buffer.from(encodedSignature, 'base64url'),
    encodedPayload,
  };
}

function isTriple(parts: string[]): parts is [string, string, string] {
  return parts.length === 3;
}

async function signatureValid(
  signed: SignedToken,
  keys: KeySource,
): Promise<boolean> {
  const { algorithm } = signed;
  if (isHmac(algorithm)) {
    if (keys.kind !== 'secret') {
      throw invalidToken('The token algorithm does not match the key.');
    }
    return hmacValid(signed, HMAC_ALGORITHMS[algorithm].hash, keys.secret);
  }
  if (keys.kind === 'secret') {
    throw invalidToken('The token algorithm does not match the key.');
  }
  const key =
    keys.kind === 'public' ? keys.key : await keys.jwks.key(signed.keyId);
  const { kind, hash } = PUBLIC_KEY_ALGORITHMS[algorithm];
  if (!keyMatches(key, kind)) {
    throw invalidToken('The token algorithm does not match the key.');
  }
  return verify(hash, signed.data, verifyKey(key, kind), signed.signature);
}

function hmacValid(signed: SignedToken, hash: string, secret: Buffer): boolean {
  const expected = createHmac(hash, secret).update(signed.data).digest();
  return (
    expected.length === signed.signature.length &&
    timingSafeEqual(expected, signed.signature)
  );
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

function checkTimes(claims: JwtClaims, tolerance: number): void {
  const now = Date.now();
  const expires = claims['exp'];
  if (
    expires !== undefined &&
    (typeof expires !== 'number' || now > expires * 1000 + tolerance)
  ) {
    throw invalidToken('The token has expired.');
  }
  const notBefore = claims['nbf'];
  if (
    notBefore !== undefined &&
    (typeof notBefore !== 'number' || now < notBefore * 1000 - tolerance)
  ) {
    throw invalidToken('The token is not valid yet.');
  }
}

function checkIssuer(
  claims: JwtClaims,
  issuers: readonly string[] | undefined,
): void {
  if (issuers === undefined) {
    return;
  }
  const issuer = claims['iss'];
  if (typeof issuer !== 'string' || !issuers.includes(issuer)) {
    throw invalidToken('The token issuer is not accepted.');
  }
}

function checkAudience(
  claims: JwtClaims,
  audiences: readonly string[] | undefined,
): void {
  if (audiences === undefined) {
    return;
  }
  if (!stringList(claims['aud']).some((value) => audiences.includes(value))) {
    throw invalidToken('The token audience is not accepted.');
  }
}

function defaultPrincipal(claims: JwtClaims): Omit<Principal, 'strategy'> {
  if (typeof claims['sub'] !== 'string') {
    throw invalidToken('The token has no subject.');
  }
  return { id: claims['sub'], roles: rolesOf(claims), claims };
}

function rolesOf(claims: JwtClaims): string[] {
  if (Array.isArray(claims['roles'])) {
    return stringList(claims['roles']);
  }
  if (typeof claims['scope'] === 'string') {
    return claims['scope'].split(' ').filter((scope) => scope !== '');
  }
  return [];
}

function decodeJson(part: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch (error) {
    throw invalidToken('The token is malformed.', error);
  }
  if (!isJsonObject(value)) {
    throw invalidToken('The token is malformed.');
  }
  return value;
}

/** A claim as a list of strings: a string is a list of one, others are left out. */
function stringList(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function toKey(key: string | JsonWebKey | KeyObject): KeyObject {
  if (typeof key === 'string') {
    return createPublicKey(key);
  }
  if (key instanceof KeyObject) {
    return key;
  }
  return createPublicKey({ key, format: 'jwk' });
}

function keyMatches(key: KeyObject, kind: KeyKind): boolean {
  const type = key.asymmetricKeyType;
  switch (kind) {
    case 'rsa':
    case 'rsa-pss':
      return type === 'rsa' || type === 'rsa-pss';
    case 'ec':
      return type === 'ec';
    case 'ed':
      return type === 'ed25519' || type === 'ed448';
  }
}

function toList(
  value: string | readonly string[] | undefined,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? [value] : value;
}
