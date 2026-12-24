import { settings } from '@tessellation/core';

import { isJsonObject } from '../json.js';
import { type JwtClaims, jwtVerifier } from './jwt.js';
import { secureUrl } from './secure-url.js';

type MaybePromise<T> = T | Promise<T>;

/** Where a provider without OpenID Connect sends users, exchanges codes and tells who a user is. */
export interface OAuthEndpoints {
  authorization: string;
  token: string;
  userInfo: string;
}

export interface OAuthProviderOptions {
  /** The id the provider gave this application. */
  clientId: string;
  /** The secret the provider gave this application, or a function that makes one. */
  clientSecret?: string | (() => MaybePromise<string>);
  /** The provider's OpenID Connect issuer, such as `https://accounts.google.com`. */
  issuer?: string;
  /** The endpoints of a provider without OpenID Connect, such as GitHub, in place of `issuer`. */
  endpoints?: OAuthEndpoints;
  /** What to ask access to. Defaults to `openid`, `email` and `profile` with an `issuer`. */
  scopes?: readonly string[];
  /** More query parameters for the provider's sign-in page, such as `prompt`. */
  parameters?: Readonly<Record<string, string>>;
  /** How the client secret is sent. Defaults to what the provider supports, or `post` with `endpoints`. */
  clientAuthentication?: 'basic' | 'post';
  /** How long to wait for each answer of the provider. Defaults to `10s`. */
  timeout?: settings.Duration;
}

/** What the provider gave for the user, to call its API with. */
export interface OAuthTokens {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  /** Seconds the access token lasts. */
  readonly expiresIn?: number;
  readonly scope?: string;
}

export interface Attempt {
  readonly state: string;
  readonly nonce: string;
  readonly challenge: string;
  readonly redirectUri: string;
}

export interface Exchange {
  readonly code: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly redirectUri: string;
}

interface Provider {
  readonly issuer: string | undefined;
  readonly authorization: string;
  readonly token: string;
  readonly authentication: 'basic' | 'post';
  readonly claims: (tokens: OAuthTokens, nonce: string) => Promise<JwtClaims>;
}

const DISCOVERY_AGE_MS = 60 * 60 * 1000;
const OPENID_SCOPES = ['openid', 'email', 'profile'];

export class OAuthProvider {
  private readonly timeout: number;
  private provider: Promise<Provider> | undefined;
  private discovered = 0;

  constructor(private readonly options: OAuthProviderOptions) {
    const { issuer, endpoints, clientId } = options;
    if ((issuer === undefined) === (endpoints === undefined)) {
      throw new Error('oauthLogin() needs one of issuer or endpoints.');
    }
    if (clientId === '') {
      throw new Error('oauthLogin() needs a clientId.');
    }
    const urls: (string | undefined)[] = [
      issuer,
      endpoints?.authorization,
      endpoints?.token,
      endpoints?.userInfo,
    ];
    for (const url of urls.filter((item) => item !== undefined)) {
      checked(url);
    }
    this.timeout = settings.toMilliseconds(
      options.timeout ?? '10s',
      'oauthLogin() timeout',
    );
  }

  async authorizationUrl(attempt: Attempt): Promise<string> {
    const { clientId, issuer, parameters = {} } = this.options;
    const { authorization } = await this.resolved();
    const scopes =
      this.options.scopes ?? (issuer === undefined ? [] : OPENID_SCOPES);
    const url = new URL(authorization);
    const query = {
      ...parameters,
      response_type: 'code',
      client_id: clientId,
      redirect_uri: attempt.redirectUri,
      state: attempt.state,
      code_challenge: attempt.challenge,
      code_challenge_method: 'S256',
      ...(scopes.length === 0 ? {} : { scope: scopes.join(' ') }),
      ...(issuer === undefined ? {} : { nonce: attempt.nonce }),
    };
    for (const [name, value] of Object.entries(query)) {
      url.searchParams.set(name, value);
    }
    return url.href;
  }

  async exchange(
    exchange: Exchange,
  ): Promise<{ claims: JwtClaims; tokens: OAuthTokens }> {
    const { token, authentication, claims } = await this.resolved();
    const { clientId, clientSecret } = this.options;
    const secret =
      typeof clientSecret === 'function' ? await clientSecret() : clientSecret;
    const inHeader = secret !== undefined && authentication === 'basic';
    const answer = await this.fetchJson(token, {
      method: 'POST',
      headers: inHeader
        ? { authorization: basicCredentials(clientId, secret) }
        : {},
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: exchange.code,
        redirect_uri: exchange.redirectUri,
        code_verifier: exchange.verifier,
        ...(inHeader ? {} : { client_id: clientId }),
        ...(secret === undefined || inHeader ? {} : { client_secret: secret }),
      }),
    });
    const tokens = tokensOf(answer);
    return { claims: await claims(tokens, exchange.nonce), tokens };
  }

  async issuer(): Promise<string | undefined> {
    return (await this.resolved()).issuer;
  }

  private async resolved(): Promise<Provider> {
    const now = Date.now();
    if (
      this.provider === undefined ||
      now - this.discovered > DISCOVERY_AGE_MS
    ) {
      this.discovered = now;
      this.provider = this.resolve();
    }
    try {
      return await this.provider;
    } catch (error) {
      this.provider = undefined;
      throw error;
    }
  }

  private async resolve(): Promise<Provider> {
    const { issuer, endpoints, clientAuthentication } = this.options;
    if (endpoints !== undefined) {
      return {
        issuer: undefined,
        authorization: endpoints.authorization,
        token: endpoints.token,
        authentication: clientAuthentication ?? 'post',
        claims: (tokens) => this.userInfo(endpoints.userInfo, tokens),
      };
    }
    return this.discover(issuer ?? '');
  }

  private async discover(issuer: string): Promise<Provider> {
    const document = await this.fetchJson(
      `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
    );
    if (document['issuer'] !== issuer) {
      throw new Error(
        `The provider at ${issuer} says its issuer is ${JSON.stringify(document['issuer'])}.`,
      );
    }
    const methods = document['token_endpoint_auth_methods_supported'];
    const supported = Array.isArray(methods) ? methods : [];
    const verify = jwtVerifier({
      jwksUrl: endpointOf(document, 'jwks_uri'),
      issuer,
      audience: this.options.clientId,
    });
    return {
      issuer,
      authorization: endpointOf(document, 'authorization_endpoint'),
      token: endpointOf(document, 'token_endpoint'),
      authentication:
        this.options.clientAuthentication ??
        (supported.includes('client_secret_post') ? 'post' : 'basic'),
      claims: async ({ idToken }, nonce) => {
        if (idToken === undefined) {
          throw new Error('The provider sent no ID token.');
        }
        return checkedClaims(await verify(idToken), {
          nonce,
          clientId: this.options.clientId,
        });
      },
    };
  }

  private async userInfo(
    url: string,
    { accessToken }: OAuthTokens,
  ): Promise<JwtClaims> {
    return this.fetchJson(url, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  }

  private async fetchJson(
    url: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: URLSearchParams;
    } = {},
  ): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
      ...init,
      headers: {
        accept: 'application/json',
        'user-agent': 'tessellation',
        ...init.headers,
      },
      redirect: init.method === 'POST' ? 'error' : 'follow',
      signal: AbortSignal.timeout(this.timeout),
    });
    const text = await response.text();
    const answer = parsed(text);
    if (!response.ok || answer === undefined || 'error' in answer) {
      throw new Error(
        `${new URL(url).host} answered ${response.status}${reasonOf(answer)}.`,
      );
    }
    return answer;
  }
}

function checkedClaims(
  claims: JwtClaims,
  { nonce, clientId }: { nonce: string; clientId: string },
): JwtClaims {
  if (claims['nonce'] !== nonce) {
    throw new Error('The ID token belongs to another sign-in.');
  }
  if (claims['azp'] !== undefined && claims['azp'] !== clientId) {
    throw new Error('The ID token was issued to another application.');
  }
  if (typeof claims['sub'] !== 'string') {
    throw new TypeError('The ID token has no subject.');
  }
  return claims;
}

function tokensOf(answer: Readonly<Record<string, unknown>>): OAuthTokens {
  const accessToken = answer['access_token'];
  if (typeof accessToken !== 'string') {
    throw new TypeError('The provider sent no access token.');
  }
  const {
    refresh_token: refreshToken,
    id_token: idToken,
    expires_in: expiresIn,
    scope,
  } = answer;
  return {
    accessToken,
    ...(typeof refreshToken === 'string' ? { refreshToken } : {}),
    ...(typeof idToken === 'string' ? { idToken } : {}),
    ...(typeof expiresIn === 'number' ? { expiresIn } : {}),
    ...(typeof scope === 'string' ? { scope } : {}),
  };
}

function endpointOf(
  document: Readonly<Record<string, unknown>>,
  name: string,
): string {
  const url = document[name];
  if (typeof url !== 'string') {
    throw new TypeError(`The provider's configuration has no ${name}.`);
  }
  return checked(url);
}

function checked(url: string): string {
  return secureUrl(url, 'oauthLogin() talks to providers');
}

function basicCredentials(id: string, secret: string): string {
  const [user, password] = [id, secret].map((part) =>
    new URLSearchParams({ part }).toString().slice('part='.length),
  );
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
    // eslint-disable-next-line tessellation/require-error-cause -- an answer that is not JSON is reported with its status.
  } catch {
    return undefined;
  }
}

function reasonOf(answer: Record<string, unknown> | undefined): string {
  const reason = [answer?.['error'], answer?.['error_description']].filter(
    (part) => typeof part === 'string',
  );
  return reason.length === 0 ? '' : `: ${reason.join(', ')}`;
}
