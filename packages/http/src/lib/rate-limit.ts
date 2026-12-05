import { inject, InjectionToken } from '@tessellation/core';

import { documentErrors } from './documented-errors.js';
import { errorReply, tooManyRequests } from './errors.js';
import type { Middleware, MiddlewareContext } from './routes.js';

export interface RateLimitHit {
  /** Requests counted for the key in the current window, including this one. */
  count: number;
  /** When the window ends, in epoch milliseconds. */
  resetAt: number;
}

/**
 * Counts requests per key in fixed windows. The default keeps counts in
 * memory, per process; provide another (such as one backed by Redis) to
 * share limits across instances.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number): RateLimitHit | Promise<RateLimitHit>;
}

/**
 * Fixed-window counts in memory, swept as windows expire. Holds at most
 * `maxKeys` keys (100,000 by default): beyond that, expired windows are
 * dropped, then the oldest, so a flood of distinct clients cannot exhaust
 * memory.
 */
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
      // Delete first, so the map stays ordered from oldest window to newest.
      this.windows.delete(key);
      if (this.windows.size >= this.maxKeys) {
        this.sweep();
        for (const oldest of this.windows.keys()) {
          if (this.windows.size < this.maxKeys) {
            break;
          }
          this.windows.delete(oldest);
        }
      }
      this.windows.set(key, entry);
      this.sweeper ??= setInterval(
        () => this.sweep(),
        Math.max(windowMs, 1000),
      ).unref();
    }
    entry.count += 1;
    return entry;
  }

  /** Number of keys being tracked. */
  get size(): number {
    return this.windows.size;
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
  /** Window length in milliseconds. */
  window: number;
  /** Separates these counts from other limits. Defaults to `default`. */
  name?: string;
  /**
   * What to count by. Defaults to the client IP (see `http.trustProxy`).
   * Return undefined to skip the limit for a request.
   */
  key?: (context: MiddlewareContext) => string | undefined;
}

/**
 * Limits how often a client may call the routes it wraps. Adds
 * `ratelimit-limit`, `ratelimit-remaining` and `ratelimit-reset` headers, and
 * answers 429 with `retry-after` once the limit is reached.
 *
 * ```ts
 * r.post('/login', { middleware: [rateLimit({ limit: 5, window: 60_000, name: 'login' })], ... })
 * ```
 */
export function rateLimit(options: RateLimitOptions): Middleware {
  const { limit, window } = options;
  if (!(limit > 0) || !(window > 0)) {
    throw new Error('rateLimit() needs a positive limit and window.');
  }
  const prefix = `${options.name ?? 'default'}:`;

  return documentErrors(async (context, next) => {
    const store = inject(RATE_LIMIT_STORE);
    const key =
      options.key === undefined
        ? context.request.clientIp
        : options.key(context);
    if (key === undefined) {
      return next();
    }

    let hit = store.hit(prefix + key, window);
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
    // With nested limits (global and per route), report the most restrictive.
    const inner = response.headers['ratelimit-remaining'];
    if (inner === undefined || Number(inner) > limit - hit.count) {
      for (const [name, value] of Object.entries(headers)) {
        response.header(name, value);
      }
    }
    return response;
  }, RATE_LIMITED);
}

const seconds = { type: 'integer', minimum: 0 };

/** The 429 a rate limit sends, for the OpenAPI document. */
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
