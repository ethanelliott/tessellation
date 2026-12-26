import { createHmac, type KeyObject, timingSafeEqual } from 'node:crypto';

import { settings } from '@tessellation/core';

import { isJsonObject } from '../json.js';
import { withCredential } from './credential.js';
import { invalidToken } from './invalid-token.js';
import { Jwks } from './jwks.js';
import {
  type Algorithm,
  checkSecretLength,
  HMAC_ALGORITHMS,
  isAlgorithm,
  isHmac,
  type JsonWebKey,
  toKey,
  type VerificationKey,
  verifySignature,
} from './jwt-keys.js';
import { secureUrl } from './secure-url.js';
import { withReview } from './strategy-review.js';
import type { AuthStrategy, Principal } from './strategy.js';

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
  /** Minimum time between JWKS fetches for unknown key ids. Defaults to 30s. */
  jwksCooldown?: settings.Duration;
  /** How long fetched JWKS keys are used before refetching. Defaults to 10m. */
  jwksMaxAge?: settings.Duration;
  /** Accepted algorithms. Defaults to HS256 with a secret, otherwise RS256, PS256, ES256 and EdDSA. */
  algorithms?: readonly Algorithm[];
  /** Required `iss`, one of these values. Leave it out to accept any; `undefined` throws, as a missing setting would otherwise turn the check off. */
  issuer?: string | readonly string[];
  /** Required `aud`, at least one of these values. Leave it out to accept any; `undefined` throws, as for `issuer`. */
  audience?: string | readonly string[];
  /**
   * Required `typ` header, such as `at+jwt` for access tokens (RFC 9068), so
   * that no other token signed with the same key passes for one. Compared
   * without case, and with or without `application/`. Leave it out to accept
   * any; `undefined` throws, as for `issuer`.
   */
  type?: string;
  /** Allowed clock skew for `exp`/`nbf`. Defaults to 5s. */
  clockTolerance?: settings.Duration;
  /** Refuse tokens without an `exp` claim. Defaults to true. */
  requireExpiration?: boolean;
  /** Refuse tokens issued (`iat`) longer ago than this, such as `1h`; tokens must then carry `iat`. */
  maxAge?: settings.Duration;
  /** Turns verified claims into a principal. Defaults to `sub` and `roles` or `scope`. */
  principal?: (claims: JwtClaims) => Omit<Principal, 'strategy'>;
}

type KeySource =
  | { readonly kind: 'jwks'; readonly jwks: Jwks }
  | { readonly kind: 'public'; readonly key: VerificationKey }
  | { readonly kind: 'secret'; readonly secret: Buffer };

interface Verifier {
  readonly algorithms: ReadonlySet<Algorithm>;
  readonly keys: KeySource;
  readonly issuers: readonly string[] | undefined;
  readonly audiences: readonly string[] | undefined;
  readonly type: string | undefined;
  readonly tolerance: number;
  readonly requireExpiration: boolean;
  readonly maxAge: number | undefined;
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

  const strategy: AuthStrategy = {
    name,
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    async authenticate(request) {
      const token = bearerToken(request.headers['authorization']);
      if (token === undefined) {
        return undefined;
      }
      const claims = await verifyToken(token, verifier);
      return withCredential({ ...toPrincipal(claims), strategy: name }, token);
    },
  };
  return withReview(strategy, () =>
    verifier.audiences === undefined
      ? [
          {
            level: 'advice',
            message: `jwtAuth() takes tokens that the issuer made for other applications too, because it has no audience (${name}).`,
            fix: 'Set audience to the one your tokens are issued for.',
          },
        ]
      : [],
  );
}

/**
 * Checks tokens that do not arrive as a bearer token, such as one in a link
 * or a WebSocket message, by the same rules as `jwtAuth()`. The function
 * resolves with the claims, and throws 401 when the token is not valid.
 *
 * ```ts
 * const verify = jwtVerifier({ secret, audience: 'invites' });
 * const { email } = await verify(query.token);
 * ```
 */
export function jwtVerifier(
  options: Omit<JwtAuthOptions, 'name' | 'principal'>,
): (token: string) => Promise<JwtClaims> {
  const verifier = createVerifier(options);
  return (token) => verifyToken(token, verifier);
}

function refuseUndefinedChecks(options: JwtAuthOptions): void {
  for (const option of ['issuer', 'audience', 'type'] as const) {
    if (option in options && options[option] === undefined) {
      throw new Error(
        `jwtAuth() got undefined for ${option}, which would turn that check off. Give it a value, or leave the option out to accept any.`,
      );
    }
  }
}

function createVerifier(options: JwtAuthOptions): Verifier {
  refuseUndefinedChecks(options);
  const keys = keySource(options);
  const algorithms = acceptedAlgorithms(options, keys);
  for (const option of ['jwksCooldown', 'jwksMaxAge'] as const) {
    if (options[option] !== undefined && options.jwksUrl === undefined) {
      throw new Error(`jwtAuth() only uses ${option} with jwksUrl.`);
    }
  }
  return {
    algorithms,
    keys,
    issuers: toList(options.issuer),
    audiences: toList(options.audience),
    type: options.type === undefined ? undefined : mediaType(options.type),
    tolerance: settings.toMilliseconds(
      options.clockTolerance ?? '5s',
      'jwtAuth() clockTolerance',
    ),
    requireExpiration: options.requireExpiration ?? true,
    maxAge:
      options.maxAge === undefined
        ? undefined
        : settings.toMilliseconds(options.maxAge, 'jwtAuth() maxAge'),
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
    jwks: new Jwks(secureUrl(jwksUrl ?? '', 'jwtAuth() fetches signing keys'), {
      cooldown: settings.toMilliseconds(
        options.jwksCooldown ?? '30s',
        'jwtAuth() jwksCooldown',
      ),
      maxAge: settings.toMilliseconds(
        options.jwksMaxAge ?? '10m',
        'jwtAuth() jwksMaxAge',
      ),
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
    if (keys.kind === 'secret' && isHmac(algorithm)) {
      checkSecretLength(keys.secret, algorithm, 'jwtAuth()');
    }
    algorithms.add(algorithm);
  }
  return algorithms;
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
  const signed = parseToken(token, verifier);
  if (!(await signatureValid(signed, verifier.keys))) {
    throw invalidToken('The token signature is not valid.');
  }
  const claims = decodeJson(signed.encodedPayload);
  checkTimes(claims, verifier);
  checkIssuer(claims, verifier.issuers);
  checkAudience(claims, verifier.audiences);
  return claims;
}

function parseToken(
  token: string,
  { algorithms, type }: Verifier,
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
  checkType(header['typ'], type);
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

function checkType(given: unknown, accepted: string | undefined): void {
  if (
    accepted !== undefined &&
    (typeof given !== 'string' || mediaType(given) !== accepted)
  ) {
    throw invalidToken('The token type is not accepted.');
  }
}

function mediaType(type: string): string {
  const name = type.toLowerCase();
  return name.includes('/') ? name : `application/${name}`;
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
  return verifySignature(algorithm, key, signed);
}

function hmacValid(signed: SignedToken, hash: string, secret: Buffer): boolean {
  const expected = createHmac(hash, secret).update(signed.data).digest();
  return (
    expected.length === signed.signature.length &&
    timingSafeEqual(expected, signed.signature)
  );
}

function checkTimes(claims: JwtClaims, verifier: Verifier): void {
  const now = Date.now();
  const { tolerance } = verifier;
  const expires = claims['exp'];
  if (expires === undefined && verifier.requireExpiration) {
    throw invalidToken('The token has no expiry.');
  }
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
  checkAge(claims['iat'], verifier, now);
}

function checkAge(issued: unknown, verifier: Verifier, now: number): void {
  if (verifier.maxAge === undefined) {
    return;
  }
  if (typeof issued !== 'number') {
    throw invalidToken('The token has no issue time.');
  }
  if (now > issued * 1000 + verifier.maxAge + verifier.tolerance) {
    throw invalidToken('The token is too old.');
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

function stringList(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function toList(
  value: string | readonly string[] | undefined,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? [value] : value;
}
