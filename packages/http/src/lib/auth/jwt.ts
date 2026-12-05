import {
  constants,
  createHmac,
  createPublicKey,
  type KeyObject,
  timingSafeEqual,
  verify,
} from 'node:crypto';

import { HttpError } from '../errors.js';
import type { AuthStrategy, Principal } from './strategy.js';

/** A JSON Web Key, as found in JWKS documents. */
export type JsonWebKey = Readonly<Record<string, unknown>>;

type Algorithm =
  | 'HS256'
  | 'HS384'
  | 'HS512'
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'EdDSA';

/** Each algorithm, the key type it needs and its hash. */
const ALGORITHMS: Record<
  Algorithm,
  { kind: 'secret' | 'rsa' | 'rsa-pss' | 'ec' | 'ed'; hash: string | null }
> = {
  HS256: { kind: 'secret', hash: 'sha256' },
  HS384: { kind: 'secret', hash: 'sha384' },
  HS512: { kind: 'secret', hash: 'sha512' },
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

const HMAC_KEY_BYTES = { HS256: 32, HS384: 48, HS512: 64 } as const;

export type JwtClaims = Readonly<Record<string, unknown>>;

export interface JwtAuthOptions {
  /** Strategy name, used in OpenAPI. Defaults to `bearer`. */
  name?: string;
  /** Shared secret for HS256/384/512. */
  secret?: string | Uint8Array;
  /** Public key (PEM, JWK or KeyObject) for RS*, PS*, ES* or EdDSA. */
  publicKey?: string | JsonWebKey | KeyObject;
  /** A JWKS endpoint (as published by OIDC providers); keys are cached and refreshed on rotation. */
  jwksUrl?: string;
  /**
   * With `jwksUrl`: how long a token signed with an unknown key id waits
   * before it may fetch the JWKS again, in milliseconds. Unknown ids normally
   * mean the provider rotated its keys; the wait stops forged key ids from
   * making every request fetch. Defaults to 30 seconds; 0 fetches every time.
   */
  jwksCooldown?: number;
  /**
   * With `jwksUrl`: how long fetched keys are used before they are fetched
   * again, in milliseconds. Defaults to 10 minutes; `Infinity` keeps them
   * until an unknown key id appears.
   */
  jwksMaxAge?: number;
  /** Accepted algorithms. Defaults to HS256 with a secret, otherwise RS256, PS256, ES256 and EdDSA. */
  algorithms?: readonly Algorithm[];
  /** Required `iss`, one of these values. */
  issuer?: string | readonly string[];
  /** Required `aud`, at least one of these values. */
  audience?: string | readonly string[];
  /** Allowed clock skew for `exp`/`nbf`, in milliseconds. Defaults to 5 seconds. */
  clockTolerance?: number;
  /**
   * Turns verified claims into a principal. Defaults to `sub` as the id and
   * roles from a `roles` array claim or a space-separated `scope`.
   */
  principal?: (claims: JwtClaims) => Omit<Principal, 'strategy'>;
}

/** Authenticates `Authorization: Bearer <JWT>` requests. */
export function jwtAuth(options: JwtAuthOptions): AuthStrategy {
  const name = options.name ?? 'bearer';
  const sources = [options.secret, options.publicKey, options.jwksUrl].filter(
    (s) => s !== undefined,
  );
  if (sources.length !== 1) {
    throw new Error(
      'jwtAuth() needs exactly one of secret, publicKey or jwksUrl.',
    );
  }

  const algorithms = new Set<Algorithm>(
    options.algorithms ??
      (options.secret !== undefined
        ? ['HS256']
        : ['RS256', 'PS256', 'ES256', 'EdDSA']),
  );
  for (const algorithm of algorithms) {
    const known = ALGORITHMS[algorithm] as
      (typeof ALGORITHMS)[Algorithm] | undefined;
    if (known === undefined) {
      throw new Error(`Unsupported JWT algorithm "${algorithm}".`);
    }
    if ((known.kind === 'secret') !== (options.secret !== undefined)) {
      throw new Error(
        `JWT algorithm ${algorithm} ${known.kind === 'secret' ? 'needs a secret' : 'needs a public key'}.`,
      );
    }
  }

  const secret =
    options.secret === undefined ? undefined : Buffer.from(options.secret);
  if (secret !== undefined) {
    // RFC 7518 §3.2: an HMAC key at least as long as the hash output.
    for (const algorithm of algorithms) {
      const bytes = HMAC_KEY_BYTES[algorithm as 'HS256' | 'HS384' | 'HS512'];
      if (secret.byteLength < bytes) {
        throw new Error(
          `jwtAuth() needs a secret of at least ${bytes} bytes for ${algorithm}; this one has ${secret.byteLength}.`,
        );
      }
    }
  }
  const publicKey =
    options.publicKey === undefined ? undefined : toKey(options.publicKey);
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
  const jwks =
    options.jwksUrl === undefined
      ? undefined
      : new Jwks(options.jwksUrl, {
          cooldown: options.jwksCooldown ?? 30_000,
          maxAge: options.jwksMaxAge ?? 10 * 60_000,
        });
  const issuers = toList(options.issuer);
  const audiences = toList(options.audience);
  const tolerance = options.clockTolerance ?? 5000;
  const toPrincipal = options.principal ?? defaultPrincipal;

  return {
    name,
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    async authenticate(request) {
      const authorization = request.headers['authorization'];
      if (authorization === undefined || !/^bearer\s/i.test(authorization)) {
        return undefined;
      }
      const token = authorization.slice(7).trim();

      const parts = token.split('.');
      if (parts.length !== 3) {
        throw invalid('The token is malformed.');
      }
      const [encodedHeader, encodedPayload, encodedSignature] = parts as [
        string,
        string,
        string,
      ];
      const header = decodeJson(encodedHeader);
      // RFC 7515 §4.1.11: critical extensions we do not implement must fail.
      if (header['crit'] !== undefined) {
        throw invalid(
          'The token uses critical extensions that are not supported.',
        );
      }
      const algorithm = header['alg'] as Algorithm;
      if (typeof algorithm !== 'string' || !algorithms.has(algorithm)) {
        throw invalid('The token algorithm is not accepted.');
      }

      const { kind, hash } = ALGORITHMS[algorithm];
      const data = Buffer.from(`${encodedHeader}.${encodedPayload}`);
      const signature = Buffer.from(encodedSignature, 'base64url');

      let valid: boolean;
      if (kind === 'secret') {
        const expected = createHmac(hash as string, secret as Buffer)
          .update(data)
          .digest();
        valid =
          expected.length === signature.length &&
          timingSafeEqual(expected, signature);
      } else {
        const key =
          publicKey ??
          (await (jwks as Jwks).key(
            typeof header['kid'] === 'string' ? header['kid'] : undefined,
          ));
        if (!keyMatches(key, kind)) {
          throw invalid('The token algorithm does not match the key.');
        }
        valid = verify(
          hash,
          data,
          kind === 'rsa-pss'
            ? {
                key,
                padding: constants.RSA_PKCS1_PSS_PADDING,
                saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
              }
            : kind === 'ec'
              ? { key, dsaEncoding: 'ieee-p1363' }
              : key,
          signature,
        );
      }
      if (!valid) {
        throw invalid('The token signature is not valid.');
      }

      const claims = decodeJson(encodedPayload);
      const now = Date.now();
      if (
        claims['exp'] !== undefined &&
        (typeof claims['exp'] !== 'number' ||
          now > claims['exp'] * 1000 + tolerance)
      ) {
        throw invalid('The token has expired.');
      }
      if (
        claims['nbf'] !== undefined &&
        (typeof claims['nbf'] !== 'number' ||
          now < claims['nbf'] * 1000 - tolerance)
      ) {
        throw invalid('The token is not valid yet.');
      }
      if (issuers !== undefined && !issuers.includes(claims['iss'] as string)) {
        throw invalid('The token issuer is not accepted.');
      }
      if (audiences !== undefined) {
        const audience =
          toList(claims['aud'] as string | string[] | undefined) ?? [];
        if (!audience.some((value) => audiences.includes(value))) {
          throw invalid('The token audience is not accepted.');
        }
      }

      return { ...toPrincipal(claims), strategy: name };
    },
  };
}

function defaultPrincipal(claims: JwtClaims): Omit<Principal, 'strategy'> {
  if (typeof claims['sub'] !== 'string') {
    throw invalid('The token has no subject.');
  }
  const roles = Array.isArray(claims['roles'])
    ? claims['roles'].filter((role): role is string => typeof role === 'string')
    : typeof claims['scope'] === 'string'
      ? claims['scope'].split(' ').filter((scope) => scope !== '')
      : [];
  return { id: claims['sub'], roles, claims };
}

function invalid(message: string): HttpError {
  return new HttpError(401, message, {
    code: 'invalid_token',
    headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
  });
}

function decodeJson(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    );
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // reported below
  }
  throw invalid('The token is malformed.');
}

function toKey(key: string | JsonWebKey | KeyObject): KeyObject {
  if (typeof key === 'string') {
    return createPublicKey(key);
  }
  if ('asymmetricKeyType' in key) {
    return key as KeyObject;
  }
  return createPublicKey({ key: key as never, format: 'jwk' });
}

function keyMatches(key: KeyObject, kind: string): boolean {
  const type = key.asymmetricKeyType;
  switch (kind) {
    case 'rsa':
    case 'rsa-pss':
      return type === 'rsa' || type === 'rsa-pss';
    case 'ec':
      return type === 'ec';
    case 'ed':
      return type === 'ed25519' || type === 'ed448';
    default:
      return false;
  }
}

function toList(
  value: string | readonly string[] | undefined,
): readonly string[] | undefined {
  return value === undefined
    ? undefined
    : typeof value === 'string'
      ? [value]
      : value;
}

/**
 * Keys from a JWKS endpoint, cached and refreshed when an unknown key id
 * appears. If a refresh fails, the cached keys stay in use, and the endpoint
 * is not asked again before the cooldown, so an outage of the identity
 * provider neither takes authentication down nor floods the provider.
 */
class Jwks {
  private keys = new Map<string, KeyObject>();
  /** When keys were last fetched successfully. */
  private fetched = 0;
  /** When a fetch was last tried, successfully or not. */
  private attempted = 0;
  private failed = false;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly url: string,
    private readonly timing: { cooldown: number; maxAge: number },
  ) {}

  async key(kid: string | undefined): Promise<KeyObject> {
    const now = Date.now();
    const sinceAttempt = now - this.attempted;
    const coolingDown = sinceAttempt < this.timing.cooldown;
    // Refresh stale keys, but after a failure only once per cooldown.
    const stale =
      now - this.fetched > this.timing.maxAge && !(this.failed && coolingDown);
    // Refresh for unknown ids (key rotation), at most once per cooldown.
    const unknown = kid !== undefined && !this.keys.has(kid) && !coolingDown;
    let failure: unknown;
    if (stale || unknown) {
      this.pending ??= this.refresh().finally(() => {
        this.pending = undefined;
      });
      try {
        await this.pending;
      } catch (error) {
        failure = error;
      }
    }

    const key =
      kid === undefined
        ? this.keys.size === 1
          ? [...this.keys.values()][0]
          : undefined
        : this.keys.get(kid);
    if (key === undefined) {
      // Without a working endpoint we cannot tell a rotated key from a forged one.
      if (failure !== undefined) {
        throw new HttpError(503, 'The signing keys could not be loaded.', {
          cause: failure,
          code: 'signing_keys_unavailable',
        });
      }
      throw invalid('The token was signed with an unknown key.');
    }
    return key;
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
      const { keys = [] } = (await response.json()) as {
        keys?: (JsonWebKey & { kid?: string; use?: string })[];
      };
      const next = new Map<string, KeyObject>();
      for (const jwk of keys) {
        if (jwk.use !== undefined && jwk.use !== 'sig') {
          continue;
        }
        try {
          next.set(
            jwk.kid ?? '',
            createPublicKey({ key: jwk as never, format: 'jwk' }),
          );
        } catch {
          // A key this runtime cannot use (an unsupported curve or type) must
          // not stop the others from working.
        }
      }
      this.keys = next;
      this.fetched = Date.now();
      this.failed = false;
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }
}
