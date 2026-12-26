import { inject, InjectionToken, settings } from '@tessellation/core';

import { principal } from './auth/strategy.js';
import { clientNetwork } from './client-network.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { documentErrors } from './documented-errors.js';
import { tooManyRequests } from './errors.js';
import { errorReply } from './problem-details.js';
import type { Middleware, MiddlewareContext } from './routes.js';

export interface RateLimitHit {
  /** Requests counted for the key in the current window, including this one. */
  count: number;
  /** When the window ends, in epoch milliseconds. */
  resetAt: number;
}

/** Counts requests per key in fixed windows. */
export interface RateLimitStore {
  hit: (key: string, windowMs: number) => RateLimitHit | Promise<RateLimitHit>;
}

const MAX_SWEEP_INTERVAL = 3_600_000;

/** Fixed-window counts in memory, holding at most `maxKeys` keys (100,000 by default). */
export class MemoryRateLimitStore implements RateLimitStore, Disposable {
  private readonly windows = new Map<string, RateLimitHit>();
  private sweeper: NodeJS.Timeout | undefined;
  private readonly maxKeys: number;

  constructor(options: { maxKeys?: number } = {}) {
    this.maxKeys = options.maxKeys ?? 100_000;
  }

  hit(key: string, windowMs: number): RateLimitHit {
    const now = Date.now();
    let entry = this.windows.get(key);
    if (entry === undefined || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.windows.delete(key);
      this.makeRoom();
      this.windows.set(key, entry);
      this.sweeper ??= setInterval(
        () => this.sweep(),
        Math.min(Math.max(windowMs, 1000), MAX_SWEEP_INTERVAL),
      ).unref();
    }
    entry.count += 1;
    return entry;
  }

  /** Number of keys being tracked. */
  get size(): number {
    return this.windows.size;
  }

  private makeRoom(): void {
    if (this.windows.size < this.maxKeys) {
      return;
    }
    this.sweep();
    const target = this.maxKeys - Math.ceil(this.maxKeys / 100);
    for (const oldest of this.windows.keys()) {
      if (this.windows.size <= target) {
        break;
      }
      this.windows.delete(oldest);
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) {
        this.windows.delete(key);
      }
    }
  }

  [Symbol.dispose](): void {
    clearInterval(this.sweeper);
    this.windows.clear();
  }
}

/** The store rate limits use. Defaults to a `MemoryRateLimitStore`. */
export const RATE_LIMIT_STORE = new InjectionToken<RateLimitStore>(
  'RATE_LIMIT_STORE',
  {
    factory: () => new MemoryRateLimitStore(),
  },
);

export interface RateLimitOptions {
  /** Requests allowed per window. */
  limit: number;
  /** Window length, such as `1m`. */
  window: settings.Duration;
  /**
   * Shares one count across every route this limit wraps, and lets
   * `http.rateLimits.<name>` in config override `limit`, `window` and `by`.
   * Without a name, each route is counted on its own.
   */
  name?: string;
  /**
   * Who to count: `ip` (the default), or `principal`, the authenticated
   * principal, falling back to the IP for anonymous requests. IPv6
   * addresses count by their /64 network, which one client has all of.
   */
  by?: RateLimitKey;
  /** What to count by. Defaults to the client IP; undefined skips the limit. */
  key?: (context: MiddlewareContext) => string | undefined;
}

/** Who a rate limit counts: the client IP or the authenticated principal. */
export type RateLimitKey = 'ip' | 'principal';

type RateLimitOverride = HttpSettings['rateLimits'][string];

interface Limit {
  readonly limit: number;
  readonly window: number;
  readonly key: (context: MiddlewareContext) => string | undefined;
}

/** Limits how often a client may call the routes it wraps, answering 429 past the limit. */
export function rateLimit(options: RateLimitOptions): Middleware {
  const coded = checkLimit(options, 'rateLimit()');
  const { name } = options;

  return documentErrors(async (context, next) => {
    const { limit, window, key } =
      name === undefined
        ? coded
        : withOverride(coded, inject(HttpConfig).rateLimits[name]);
    const counted = key(context);
    if (counted === undefined) {
      return next();
    }

    const scope = name ?? `${context.route.method} ${context.route.path}`;
    let hit = inject(RATE_LIMIT_STORE).hit(`${scope}:${counted}`, window);
    if (hit instanceof Promise) {
      hit = await hit;
    }

    const reset = String(
      Math.max(0, Math.ceil((hit.resetAt - Date.now()) / 1000)),
    );
    const headers: Record<string, string> = {
      'ratelimit-limit': String(limit),
      'ratelimit-remaining': String(Math.max(0, limit - hit.count)),
      'ratelimit-reset': reset,
    };

    if (hit.count > limit) {
      return errorReply(
        tooManyRequests(`Too many requests; try again in ${reset} seconds.`, {
          code: 'rate_limited',
          headers: { ...headers, 'retry-after': reset },
        }),
      );
    }

    const response = await next();
    const inner = response.headers['ratelimit-remaining'] as string | undefined;
    return inner === undefined || Number(inner) > limit - hit.count
      ? Object.entries(headers).reduce(
          (current, [header, value]) => current.header(header, value),
          response,
        )
      : response;
  }, RATE_LIMITED);
}

export function globalRateLimit(
  override: RateLimitOverride | undefined,
): Middleware | undefined {
  if (override?.limit === undefined) {
    return undefined;
  }
  return rateLimit({
    name: 'global',
    limit: override.limit,
    window: override.window ?? '1m',
  });
}

export function checkRateLimits(
  limits: Readonly<Record<string, RateLimitOverride>>,
): void {
  for (const [name, override] of Object.entries(limits)) {
    if (name === 'global' && override.by === 'principal') {
      throw new Error(
        'http.rateLimits.global runs before authentication, so it counts by ip only. Count by principal with rateLimit() on the routes instead.',
      );
    }
    if (override.window !== undefined && !isPositive(override.window)) {
      throw new Error(
        `http.rateLimits.${name}.window must be longer than zero.`,
      );
    }
  }
}

function checkLimit(options: RateLimitOptions, label: string): Limit {
  const { limit } = options;
  const window = settings.toMilliseconds(options.window, `${label} window`);
  if (!isPositive(limit) || !isPositive(window) || window === Infinity) {
    throw new Error(`${label} needs a positive limit and window.`);
  }
  return { limit, window, key: keyFor(options) };
}

function withOverride(
  coded: Limit,
  override: RateLimitOverride | undefined,
): Limit {
  if (override === undefined) {
    return coded;
  }
  return {
    limit: override.limit ?? coded.limit,
    window: override.window ?? coded.window,
    key: override.by === undefined ? coded.key : keyFor({ by: override.by }),
  };
}

function keyFor({
  key,
  by = 'ip',
}: Pick<RateLimitOptions, 'key' | 'by'>): Limit['key'] {
  if (key !== undefined) {
    return key;
  }
  if (by === 'ip') {
    return (context) => clientNetwork(context.request.clientIp);
  }
  return ({ request }) => {
    const current = principal({ optional: true });
    return current === undefined
      ? `ip:${clientNetwork(request.clientIp)}`
      : `principal:${current.strategy}:${current.id}`;
  };
}

const seconds = { type: 'integer', minimum: 0 };

const RATE_LIMITED = {
  429: {
    description: 'Too many requests: the rate limit was reached.',
    headers: {
      'Retry-After': {
        description: 'Seconds until the client may try again.',
        schema: seconds,
      },
      'RateLimit-Limit': {
        description: 'Requests allowed per window.',
        schema: seconds,
      },
      'RateLimit-Remaining': {
        description: 'Requests left in the current window.',
        schema: seconds,
      },
      'RateLimit-Reset': {
        description: 'Seconds until the current window ends.',
        schema: seconds,
      },
    },
  },
};

function isPositive(value: number): boolean {
  return !Number.isNaN(value) && value > 0;
}
