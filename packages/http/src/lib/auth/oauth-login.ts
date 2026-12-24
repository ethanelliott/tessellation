import { createHash, randomBytes } from 'node:crypto';

import { inject, InjectionToken, Logger } from '@tessellation/core';

import type { CookieOptions } from '../cookies.js';
import { HttpError } from '../errors.js';
import { isJsonObject } from '../json.js';
import { redirect, type Reply } from '../reply.js';
import type { HttpRequest } from '../request.js';
import { routes, type RouteTree } from '../routes.js';
import type { JwtClaims } from './jwt.js';
import {
  OAuthProvider,
  type OAuthProviderOptions,
  type OAuthTokens,
} from './oauth-provider.js';

type MaybePromise<T> = T | Promise<T>;

/** A user the provider has signed in. */
export interface OAuthLogin {
  /**
   * The provider's claims: of a verified ID token, where `sub` identifies the
   * user, or with `endpoints` the user info as the provider sends it.
   */
  readonly claims: JwtClaims;
  readonly tokens: OAuthTokens;
  /** Where to send the user, always on `origin`: from `?returnTo=`, or `/`. */
  readonly returnTo: string;
}

export interface OAuthLoginOptions extends OAuthProviderOptions {
  /** This application's own origin, such as `https://app.example.com`. */
  origin: string;
  /**
   * Runs once the provider has signed a user in: find or create your user,
   * and call `signIn()`. The user is then sent to `returnTo`, unless this
   * returns a reply.
   */
  onLogin: (login: OAuthLogin) => MaybePromise<Reply | undefined>;
  /** Answers a sign-in that failed, for example with a redirect to the login page. Defaults to an error response. */
  onFailure?: (error: HttpError) => MaybePromise<Reply>;
}

interface Pending {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly returnTo: string;
}

interface Login {
  readonly provider: OAuthProvider;
  readonly options: OAuthLoginOptions;
  readonly cookieName: string;
  readonly cookie: CookieOptions;
  readonly redirectUri: string;
}

const LONGEST_RETURN = 1024;

/**
 * Routes that sign users in with another provider, such as Google or GitHub.
 * `GET <path>` sends the user there, and `GET <path>/callback`, the redirect
 * URI to register with the provider, brings them back to `onLogin`. Uses the
 * authorization code flow with PKCE.
 *
 * ```ts
 * provideRoutes(
 *   oauthLogin('/login/google', () => ({
 *     origin: 'https://app.example.com',
 *     issuer: 'https://accounts.google.com',
 *     clientId: inject(LoginConfig).googleId,
 *     clientSecret: inject(LoginConfig).googleSecret.reveal(),
 *     onLogin: async ({ claims }) => {
 *       const user = await inject(Users).fromGoogle(claims);
 *       await signIn({ id: user.id, roles: user.roles });
 *     },
 *   })),
 * );
 * ```
 */
export function oauthLogin(
  path: string,
  options: OAuthLoginOptions | (() => OAuthLoginOptions),
): RouteTree {
  const fixed =
    typeof options === 'function' ? undefined : loginOf(path, options);
  const LOGIN = new InjectionToken<Login>(`oauthLogin(${path})`, {
    factory: () =>
      fixed ??
      loginOf(path, typeof options === 'function' ? options() : options),
  });

  return routes(path, (r) => [
    r.get('/', {
      hidden: true,
      handler: ({ request }) => {
        const login = inject(LOGIN);
        return answered(login, () => begin(login, request));
      },
    }),
    r.get('/callback', {
      hidden: true,
      handler: ({ request }) => {
        const login = inject(LOGIN);
        return answered(login, () => complete(login, request));
      },
    }),
  ]);
}

function loginOf(path: string, options: OAuthLoginOptions): Login {
  const { origin } = options;
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error(
      `oauthLogin() needs an origin such as https://app.example.com, not ${origin}.`,
    );
  }
  const secure = origin.startsWith('https:');
  const name = `oauth${path.replaceAll(/[^\w-]+/g, '-')}`;
  return {
    provider: new OAuthProvider(options),
    options,
    cookieName: secure ? `__Host-${name}` : name,
    cookie: { secure, maxAge: '10m' },
    redirectUri: `${origin}${path.replace(/\/$/, '')}/callback`,
  };
}

async function answered(
  { options }: Login,
  run: () => Promise<Reply>,
): Promise<Reply> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof LoginError) || options.onFailure === undefined) {
      throw error;
    }
    if (error.status >= 500) {
      inject(Logger).child('http').error('Sign-in failed', { err: error });
    }
    return options.onFailure(error);
  }
}

async function begin(login: Login, request: HttpRequest): Promise<Reply> {
  const pending: Pending = {
    state: randomText(),
    nonce: randomText(),
    verifier: randomText(),
    returnTo: returnTarget(request, login.options.origin),
  };
  const location = await reached(() =>
    login.provider.authorizationUrl({
      ...pending,
      challenge: createHash('sha256')
        .update(pending.verifier)
        .digest('base64url'),
      redirectUri: login.redirectUri,
    }),
  );
  return redirect(location, 302)
    .cookie(login.cookieName, encode(pending), login.cookie)
    .header('cache-control', 'no-store');
}

async function complete(login: Login, request: HttpRequest): Promise<Reply> {
  const answer = new URLSearchParams(request.queryString);
  const pending = decode(request.cookie(login.cookieName));
  if (pending?.state !== answer.get('state')) {
    throw new LoginError(
      400,
      'The sign-in took too long, or began in another browser. Try again.',
      { code: 'login_expired' },
    );
  }
  const found = await reached(async () => {
    const code = await codeOf(answer, login.provider);
    return login.provider.exchange({
      code,
      nonce: pending.nonce,
      verifier: pending.verifier,
      redirectUri: login.redirectUri,
    });
  });
  const { returnTo } = pending;
  const reply =
    (await login.options.onLogin({ ...found, returnTo })) ??
    redirect(returnTo, 303);
  return reply
    .clearCookie(login.cookieName, { secure: login.cookie.secure ?? true })
    .header('cache-control', 'no-store');
}

async function codeOf(
  answer: URLSearchParams,
  provider: OAuthProvider,
): Promise<string> {
  const sender = answer.get('iss');
  const issuer = await provider.issuer();
  if (sender !== null && issuer !== undefined && sender !== issuer) {
    throw new Error(`The answer came from ${sender}.`);
  }
  const error = answer.get('error');
  if (error === 'access_denied') {
    throw new LoginError(403, 'The sign-in was cancelled.', {
      code: 'login_denied',
    });
  }
  const code = answer.get('code');
  if (error !== null || code === null) {
    throw new Error(
      `The provider answered ${error ?? 'without a code'}: ${answer.get('error_description') ?? ''}`,
    );
  }
  return code;
}

class LoginError extends HttpError {}

async function reached<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof LoginError) {
      throw error;
    }
    throw new LoginError(502, 'The sign-in provider could not be used.', {
      cause: error,
      code: 'login_failed',
    });
  }
}

function returnTarget(request: HttpRequest, origin: string): string {
  const wanted =
    new URLSearchParams(request.queryString).get('returnTo') ?? '/';
  const inside =
    wanted.startsWith('/') &&
    wanted.length <= LONGEST_RETURN &&
    URL.canParse(wanted, origin) &&
    new URL(wanted, origin).origin === origin;
  return new URL(inside ? wanted : '/', origin).href;
}

function randomText(): string {
  return randomBytes(32).toString('base64url');
}

function encode(pending: Pending): string {
  return Buffer.from(JSON.stringify(pending)).toString('base64url');
}

function decode(cookie: string | undefined): Pending | undefined {
  if (cookie === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cookie, 'base64url').toString(),
    );
    return isPending(value) ? value : undefined;
    // eslint-disable-next-line tessellation/require-error-cause -- a cookie this did not write is treated as missing.
  } catch {
    return undefined;
  }
}

function isPending(value: unknown): value is Pending {
  return (
    isJsonObject(value) &&
    ['state', 'nonce', 'verifier', 'returnTo'].every(
      (key) => typeof value[key] === 'string',
    )
  );
}
