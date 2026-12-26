import { createHash, randomBytes } from 'node:crypto';

import {
  AsyncContext,
  type DoctorFinding,
  inject,
  settings,
} from '@tessellation/core';

import type { CookieOptions } from '../cookies.js';
import { csrf, type CsrfOptions } from '../csrf.js';
import type { Reply } from '../reply.js';
import type { Middleware } from '../routes.js';
import {
  MemorySessionStore,
  SESSION_STORE,
  type SessionPrincipal,
  type SessionStore,
  type StoredSession,
} from './session-store.js';
import { withReview } from './strategy-review.js';
import type { AuthStrategy, Principal } from './strategy.js';

/** The cookie a session's token travels in. */
export interface SessionCookieOptions extends Pick<
  CookieOptions,
  'domain' | 'sameSite' | 'secure'
> {
  /** Defaults to `__Host-session`, or `session` with a `domain` or without `secure`. */
  name?: string;
}

export interface SessionAuthOptions {
  /** Strategy name, used in OpenAPI. Defaults to `session`. */
  name?: string;
  /** How long a session lasts without being used. Defaults to `7d`. */
  idleTimeout?: settings.Duration;
  /** How long a session lasts however much it is used. Defaults to `30d`. */
  maxAge?: settings.Duration;
  cookie?: SessionCookieOptions;
  /**
   * Which other origins may send writes with the session's cookie, as for
   * `csrf()`. Set false to turn that check off.
   */
  csrf?: CsrfOptions | false;
  /**
   * Turns what `signIn()` stored into the request's principal, to read roles
   * afresh on each request. Returning undefined ends the session.
   */
  principal?: (
    stored: SessionPrincipal,
  ) => MaybePromise<SessionPrincipal | undefined>;
}

type MaybePromise<T> = T | Promise<T>;

interface Policy {
  readonly idleMs: number;
  readonly maxMs: number;
  readonly cookieName: string;
  readonly cookie: CookieOptions;
}

interface RequestSession {
  readonly store: SessionStore;
  readonly policy: Policy;
  key?: string | undefined;
  cookie?: { readonly value: string; readonly maxAge: number } | undefined;
}

const CurrentSession = new AsyncContext<RequestSession>('session');

const TOKEN_BYTES = 32;
const RENEWALS_PER_TIMEOUT = 20;

/**
 * Authenticates requests by a session cookie, set by `signIn()`. Sessions live
 * in `SESSION_STORE`, in memory by default; share them between instances with
 * the Redis store from `@tessellation/redis`. Writes that another origin sends
 * with the cookie get 403.
 *
 * ```ts
 * provideAuth(sessionAuth({ idleTimeout: '14d' }));
 *
 * r.post('/login', {
 *   body: Credentials,
 *   handler: async ({ body }) => {
 *     const user = await users.byEmail(body.email);
 *     if (!(await verifyPassword(body.password, user?.passwordHash))) {
 *       throw unauthorized('The email or password is wrong.');
 *     }
 *     await signIn({ id: user.id, roles: user.roles });
 *     return noContent();
 *   },
 * });
 * ```
 */
export function sessionAuth(options: SessionAuthOptions = {}): AuthStrategy {
  const name = options.name ?? 'session';
  const policy = policyOf(options);
  const guard = options.csrf === false ? undefined : csrf(options.csrf);

  const strategy: AuthStrategy = {
    name,
    scheme: { type: 'apiKey', in: 'cookie', name: policy.cookieName },
    middleware: sessionMiddleware(policy, guard),
    async authenticate(request) {
      const token = request.cookie(policy.cookieName);
      const current = CurrentSession.get();
      if (token === undefined || token === '' || current === undefined) {
        return undefined;
      }
      const stored = await resume(current, token);
      if (stored === undefined) {
        return undefined;
      }
      const found =
        options.principal === undefined
          ? stored
          : await options.principal(stored);
      if (found === undefined) {
        await end(current);
        return undefined;
      }
      return { ...found, strategy: name };
    },
  };
  return withReview(strategy, () => reviewStore());
}

function policyOf(options: SessionAuthOptions): Policy {
  const {
    name,
    secure = true,
    domain,
    sameSite = 'lax',
  } = options.cookie ?? {};
  const hostOnly = secure && domain === undefined;
  return {
    idleMs: settings.toMilliseconds(
      options.idleTimeout ?? '7d',
      'sessionAuth() idleTimeout',
    ),
    maxMs: settings.toMilliseconds(
      options.maxAge ?? '30d',
      'sessionAuth() maxAge',
    ),
    cookieName: name ?? (hostOnly ? '__Host-session' : 'session'),
    cookie: {
      secure,
      sameSite,
      ...(domain === undefined ? {} : { domain }),
    },
  };
}

function reviewStore(): DoctorFinding[] {
  return inject(SESSION_STORE) instanceof MemorySessionStore
    ? [
        {
          level: 'advice',
          message:
            'Sessions are kept in memory, so a restart signs everyone out, and instances do not share them.',
          fix: 'Provide a SESSION_STORE, such as RedisSessionStore from @tessellation/redis.',
        },
      ]
    : [];
}

function sessionMiddleware(
  policy: Policy,
  guard: Middleware | undefined,
): Middleware {
  return async (context, next) => {
    const current: RequestSession = { store: inject(SESSION_STORE), policy };
    const run = async (): Promise<Reply> => CurrentSession.run(current, next);
    const carriesSession =
      context.request.cookie(policy.cookieName) !== undefined;
    const answer =
      guard !== undefined && carriesSession
        ? await guard(context, run)
        : await run();
    return withCookie(answer, current);
  };
}

function withCookie(answer: Reply, { cookie, policy }: RequestSession): Reply {
  if (cookie === undefined) {
    return answer;
  }
  const { cookieName, cookie: attributes } = policy;
  const sent =
    cookie.value === ''
      ? answer.clearCookie(cookieName, attributes)
      : answer.cookie(cookieName, cookie.value, {
          ...attributes,
          maxAge: cookie.maxAge,
        });
  return 'cache-control' in sent.headers
    ? sent
    : sent.header('cache-control', 'no-store');
}

async function resume(
  current: RequestSession,
  token: string,
): Promise<SessionPrincipal | undefined> {
  const { store, policy } = current;
  const key = keyOf(token);
  const session = await store.get(key);
  const now = Date.now();
  if (session === undefined || session.expiresAt <= now) {
    return undefined;
  }
  if (now - session.renewedAt >= policy.idleMs / RENEWALS_PER_TIMEOUT) {
    const renewed: StoredSession = { ...session, renewedAt: now };
    const ttl = Math.min(policy.idleMs, session.expiresAt - now);
    if (!(await store.renew(key, renewed, ttl))) {
      return undefined;
    }
    current.cookie = { value: token, maxAge: ttl };
  }
  current.key = key;
  return session.principal;
}

async function end(current: RequestSession): Promise<void> {
  const { key, store } = current;
  current.key = undefined;
  current.cookie = { value: '', maxAge: 0 };
  if (key !== undefined) {
    await store.delete(key);
  }
}

function keyOf(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

function currentSession(caller: string): RequestSession {
  const current = CurrentSession.get();
  if (current === undefined) {
    throw new Error(
      `${caller}() works in a request, with sessionAuth() in provideAuth().`,
    );
  }
  return current;
}

/**
 * Starts a session for `principal` and sends its cookie with the response,
 * ending the request's session if it had one. `principal()` returns it from
 * the next request on.
 *
 * ```ts
 * await signIn({ id: user.id, roles: user.roles, claims: { plan: user.plan } });
 * ```
 */
export async function signIn(
  principal: Pick<Principal, 'id'> & Partial<SessionPrincipal>,
): Promise<void> {
  const current = currentSession('signIn');
  const { store, policy } = current;
  await end(current);
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const key = keyOf(token);
  const now = Date.now();
  const ttl = Math.min(policy.idleMs, policy.maxMs);
  await store.create(
    key,
    {
      principal: { roles: [], claims: {}, ...principal },
      createdAt: now,
      renewedAt: now,
      expiresAt: now + policy.maxMs,
    },
    ttl,
  );
  current.key = key;
  current.cookie = { value: token, maxAge: ttl };
}

/** Ends the request's session, if it has one, and clears its cookie. */
export async function signOut(): Promise<void> {
  await end(currentSession('signOut'));
}

/**
 * Ends every session of a principal: after a password change, or for a lost
 * device. `keepCurrent` leaves the request's own session. Outside a request,
 * use `inject(SESSION_STORE).deleteFor(id)`.
 */
export async function signOutEverywhere(
  principalId: string,
  options: { keepCurrent?: boolean } = {},
): Promise<void> {
  const { store, key } = currentSession('signOutEverywhere');
  await store.deleteFor(
    principalId,
    options.keepCurrent === true ? key : undefined,
  );
}
