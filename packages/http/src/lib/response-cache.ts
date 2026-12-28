import { hash } from 'node:crypto';

import {
  Cache,
  CacheConfig,
  type CacheLoadOptions,
  currentLocale,
  inject,
  type settings,
} from '@tessellation/core';
import { tenantKey } from '@tessellation/core/integration';

import { annotate } from './annotate.js';
import { IDENTIFIES, SECURED } from './auth/provide-auth.js';
import { principal } from './auth/strategy.js';
import { encodeReply } from './payload.js';
import { Reply } from './reply.js';
import { MiddlewareContextImpl } from './request-scope.js';
import type { Middleware, MiddlewareContext } from './routes.js';
import { SETS_TENANT } from './tenancy.js';
import { decodeParams } from './validation.js';

/** What `tags` of `cached()` may name a response after. */
export interface CachedRequest extends Pick<
  MiddlewareContext,
  'request' | 'route'
> {
  /** The path's parameters, as sent and not validated. */
  readonly params: Readonly<Record<string, string>>;
}

export interface CachedOptions {
  /** How long a response is served from the cache. Defaults to `cache.ttl`. */
  ttl?: settings.Duration;
  /**
   * How long after `ttl` the old response is still served at once, while one
   * request replaces it in the background. Defaults to 0.
   */
  staleFor?: settings.Duration;
  /** Names to clear responses by, with `deleteByTag()` of `Cache`. */
  tags?: readonly string[] | ((request: CachedRequest) => readonly string[]);
  /**
   * Serves one response to everyone, or to everyone in the tenant with
   * `tenancy()`, whoever is signed in. Defaults to
   * false: each principal has responses of their own, and requests with a
   * `cookie` or `authorization` header but no principal are not cached.
   */
  shared?: boolean;
  /** Request headers the response depends on, such as `accept-language`. Sent as `vary` too. */
  vary?: readonly string[];
  /** The query parameters the response depends on. Defaults to all of them. */
  query?: readonly string[];
}

interface StoredResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly at: number;
  readonly text?: string;
  readonly base64?: string;
}

const CACHES = Symbol('caches');

const STORED_STATUSES = new Set([200, 203, 204, 301, 308]);
const NOT_STORED = /\b(?:no-store|no-cache|private)\b/i;

/**
 * Keeps the responses of `GET` routes in `Cache` and answers from there
 * without running the handler. Needs `provideCache()`. Requests for a
 * response that is not there yet wait for the first one instead of all
 * running the handler. A response answered from the cache has an `age`.
 *
 * Only complete successful responses and permanent redirects are kept, and
 * none that sets a cookie, is a stream or a file, varies by a header not in
 * `vary`, or has `cache-control` with `no-store`, `no-cache` or `private`.
 * Each tenant of `tenancy()` has responses of its own.
 *
 * @example
 * ```ts
 * r.get('/products', {
 *   middleware: [cached({ ttl: '1m', staleFor: '1h', shared: true, tags: ['products'] })],
 *   handler: () => inject(Products).list(),
 * });
 * await inject(Cache).deleteByTag('products');
 * ```
 */
export function cached(options: CachedOptions = {}): Middleware {
  const policy = {
    ...options,
    vary: (options.vary ?? []).map((name) => name.toLowerCase()),
  };
  return annotate(
    (context, next) =>
      isCacheable(context, policy) ? answer(context, next, policy) : next(),
    { [CACHES]: options.shared === true ? 'shared' : 'own' },
  );
}

export function checkCacheProvided(
  routes: readonly {
    readonly method: string;
    readonly path: string;
    readonly middleware: readonly Middleware[];
  }[],
): void {
  const caching = routes.find(({ middleware }) =>
    middleware.some((entry) => CACHES in entry),
  );
  if (
    caching !== undefined &&
    inject(CacheConfig, { optional: true }) === undefined
  ) {
    throw new Error(
      `${caching.method} ${caching.path} uses cached(), but there is no cache to keep its responses in. Add provideCache() to providers.`,
    );
  }
}

export function checkCached(
  route: string,
  middleware: readonly Middleware[],
): void {
  for (const [index, entry] of middleware.entries()) {
    const caches: unknown = Reflect.get(entry, CACHES);
    const later = middleware.slice(index + 1);
    if (caches !== undefined && later.some((other) => SETS_TENANT in other)) {
      throw new Error(
        `${route} would serve one tenant's cached responses to another: list cached() after tenancy().`,
      );
    }
    if (caches === 'shared' && later.some((other) => SECURED in other)) {
      throw new Error(
        `${route} would serve its cached responses to anyone: list cached({ shared: true }) after the middleware that checks who may see them.`,
      );
    }
    if (caches === 'own' && later.some((other) => IDENTIFIES in other)) {
      throw new Error(
        `${route} would cache responses before knowing who they are for: list provideAuth() before the cached() in provideHttpMiddleware().`,
      );
    }
  }
}

type Policy = CachedOptions & { readonly vary: readonly string[] };

function isCacheable(
  { request }: MiddlewareContext,
  { shared }: Policy,
): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return false;
  }
  const { cookie, authorization } = request.headers;
  return (
    shared === true ||
    principal({ optional: true }) !== undefined ||
    (cookie === undefined && authorization === undefined)
  );
}

async function answer(
  context: MiddlewareContext,
  next: () => Promise<Reply>,
  policy: Policy,
): Promise<Reply> {
  const own: { started?: true; reply?: Reply } = {};
  const load = async (): Promise<StoredResponse | undefined> => {
    own.started = true;
    const running = next();
    outlast(context, running);
    own.reply = withVary(await running, policy.vary);
    return stored(context, own.reply, policy);
  };
  let found: StoredResponse | undefined;
  try {
    found = await inject(Cache).getOrSet(
      keyOf(context, policy),
      load,
      entryOptions(context, policy),
    );
  } catch (error) {
    if (own.started === true) {
      throw error;
    }
  }
  return own.reply ?? (found === undefined ? next() : restored(found));
}

function outlast(context: MiddlewareContext, running: Promise<unknown>): void {
  if (context instanceof MiddlewareContextImpl) {
    context.outlast(running);
  }
}

function entryOptions(
  context: MiddlewareContext,
  { ttl, staleFor, tags = [] }: Policy,
): CacheLoadOptions {
  const { request, route } = context;
  const params =
    context instanceof MiddlewareContextImpl
      ? decodeParams(context.compiledRoute.paramNames, context.rawParams)
      : {};
  return {
    ...(ttl === undefined ? {} : { ttl }),
    ...(staleFor === undefined ? {} : { staleFor }),
    tags: typeof tags === 'function' ? tags({ request, route, params }) : tags,
  };
}

function keyOf({ request, route }: MiddlewareContext, policy: Policy): string {
  const caller =
    policy.shared === true ? undefined : principal({ optional: true });
  const parts = [
    tenantKey(),
    currentLocale() ?? null,
    request.apiVersion ?? null,
    request.path,
    queryOf(request.queryString, policy.query),
    caller === undefined ? null : [caller.strategy, caller.id],
    policy.vary.map((name) => request.headers[name] ?? null),
  ];
  return `response:${route.path}:${hash('sha256', JSON.stringify(parts), 'base64url')}`;
}

function queryOf(text: string, wanted: readonly string[] | undefined): string {
  const query = new URLSearchParams(text);
  if (wanted !== undefined) {
    for (const name of new Set(query.keys())) {
      if (!wanted.includes(name)) {
        query.delete(name);
      }
    }
  }
  query.sort();
  return query.toString();
}

function namesIn(vary: string | undefined): string[] {
  return (vary ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
}

function withVary(reply: Reply, vary: readonly string[]): Reply {
  if (vary.length === 0) {
    return reply;
  }
  const names = new Set([...namesIn(reply.headers['vary']), ...vary]);
  return reply.header('vary', [...names].join(', '));
}

function stored(
  context: MiddlewareContext,
  reply: Reply,
  { vary }: Policy,
): StoredResponse | undefined {
  const { status, headers, cookies } = reply;
  if (
    !STORED_STATUSES.has(status) ||
    cookies.length > 0 ||
    NOT_STORED.test(headers['cache-control'] ?? '') ||
    namesIn(headers['vary']).some((name) => !vary.includes(name))
  ) {
    return undefined;
  }
  const encoded = encodeReply(
    reply,
    context instanceof MiddlewareContextImpl
      ? context.compiledRoute
      : undefined,
  );
  return encoded === undefined
    ? undefined
    : {
        status,
        headers: encoded.headers,
        at: Date.now(),
        ...storedBody(encoded.payload),
      };
}

function storedBody(
  payload: string | Uint8Array | undefined,
): Pick<StoredResponse, 'base64' | 'text'> {
  if (payload === undefined) {
    return {};
  }
  return typeof payload === 'string'
    ? { text: payload }
    : { base64: Buffer.from(payload).toString('base64') };
}

function restored({
  status,
  headers,
  at,
  text,
  base64,
}: StoredResponse): Reply {
  const age = Math.max(0, Math.floor((Date.now() - at) / 1000));
  return new Reply(
    status,
    base64 === undefined ? text : Buffer.from(base64, 'base64'),
    { headers: { ...headers, age: String(age) } },
  );
}
