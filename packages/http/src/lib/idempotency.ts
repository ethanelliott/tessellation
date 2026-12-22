import { createHash } from 'node:crypto';

import { inject, InjectionToken, settings } from '@tessellation/core';

import { principal } from './auth/strategy.js';
import { documentErrors } from './documented-errors.js';
import { badRequest, conflict, HttpError } from './errors.js';
import { encodeReply } from './payload.js';
import { errorReply } from './problem-details.js';
import { Reply } from './reply.js';
import { MiddlewareContextImpl } from './request-scope.js';
import type { Middleware, MiddlewareContext } from './routes.js';

/** A response kept for replay. */
export interface IdempotentResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly cookies: readonly string[];
  /** The body as sent, encoded as base64; absent when there was none. */
  readonly body?: string;
}

/** What a store holds under a key: a request still running, or its response. */
export type IdempotencyRecord =
  | { readonly state: 'running'; readonly fingerprint: string }
  | {
      readonly state: 'done';
      readonly fingerprint: string;
      readonly response: IdempotentResponse;
    };

/** Keeps idempotency keys and the responses they produced. */
export interface IdempotencyStore {
  /**
   * Claims `key` for a running request for `ttlMs`, unless it is held.
   * Returns undefined when claimed, or else what the key holds.
   */
  claim: (
    key: string,
    fingerprint: string,
    ttlMs: number,
  ) => Promise<IdempotencyRecord | undefined>;
  /** Stores the response under `key` for `ttlMs`. */
  complete: (
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ) => Promise<void>;
  /** Frees `key`, so the request can be tried again. */
  release: (key: string) => Promise<void>;
}

interface MemoryEntry {
  readonly record: IdempotencyRecord;
  readonly expiresAt: number;
}

/** Keeps idempotency keys in this process, holding at most `maxKeys` (10,000 by default). */
export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly maxKeys: number;

  constructor(options: { maxKeys?: number } = {}) {
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  /** Number of keys held, including expired ones not yet evicted. */
  get size(): number {
    return this.entries.size;
  }

  claim(
    key: string,
    fingerprint: string,
    ttlMs: number,
  ): Promise<IdempotencyRecord | undefined> {
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.expiresAt > Date.now()) {
      return Promise.resolve(entry.record);
    }
    this.store(key, { state: 'running', fingerprint }, ttlMs);
    return Promise.resolve(undefined);
  }

  complete(
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ): Promise<void> {
    this.store(key, record, ttlMs);
    return Promise.resolve();
  }

  release(key: string): Promise<void> {
    this.entries.delete(key);
    return Promise.resolve();
  }

  private store(key: string, record: IdempotencyRecord, ttlMs: number): void {
    this.entries.delete(key);
    this.entries.set(key, { record, expiresAt: Date.now() + ttlMs });
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxKeys) {
        break;
      }
      this.entries.delete(oldest);
    }
  }
}

/** The store `idempotent()` uses. Defaults to a `MemoryIdempotencyStore`. */
export const IDEMPOTENCY_STORE = new InjectionToken<IdempotencyStore>(
  'IDEMPOTENCY_STORE',
  { factory: () => new MemoryIdempotencyStore() },
);

export interface IdempotencyOptions {
  /** Refuse requests without a key with 400. Defaults to false: they run as usual. */
  required?: boolean;
  /** How long a response is replayed for. Defaults to `24h`. */
  ttl?: settings.Duration;
  /** How long a request holds its key before another may run, if it never finishes. Defaults to `1m`. */
  lockTimeout?: settings.Duration;
  /** The request header carrying the key. Defaults to `idempotency-key`. */
  header?: string;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TRY_AGAIN = new Set([408, 425, 429]);
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

interface Policy {
  readonly ttl: number;
  readonly lockTimeout: number;
  readonly header: string;
  readonly required: boolean;
}

/**
 * Makes retries of a write safe: the first request with an `Idempotency-Key`
 * header runs, and later ones with the same key get its response again,
 * marked `idempotency-replayed: true`, without running the handler. A retry
 * that arrives while the first is still running gets 409; a key reused for a
 * different method, path or query gets 422. Keys are scoped to the route and
 * the authenticated principal. Responses that ask for another try (408, 425,
 * 429 and 5xx), and streamed or file responses, are not kept, so those
 * requests run again.
 *
 * Keys live in `IDEMPOTENCY_STORE`, in memory by default; share them between
 * instances with the Redis store from `@tessellation/redis`.
 *
 * @example
 * ```ts
 * r.post('/payments', { middleware: [idempotent({ required: true })], handler: pay });
 * ```
 */
export function idempotent(options: IdempotencyOptions = {}): Middleware {
  const policy: Policy = {
    ttl: settings.toMilliseconds(options.ttl ?? '24h', 'idempotent() ttl'),
    lockTimeout: settings.toMilliseconds(
      options.lockTimeout ?? '1m',
      'idempotent() lockTimeout',
    ),
    header: (options.header ?? 'idempotency-key').toLowerCase(),
    required: options.required ?? false,
  };

  return documentErrors(
    (context, next) => {
      const { request } = context;
      const key = request.header(policy.header);
      if (SAFE_METHODS.has(request.method)) {
        return next();
      }
      if (key === undefined) {
        return policy.required ? refuse(missingKey(policy.header)) : next();
      }
      return KEY_PATTERN.test(key)
        ? runOnce(context, next, { key, policy })
        : refuse(invalidKey(policy.header));
    },
    {
      400: `The ${policy.header} header is missing or invalid.`,
      409: 'A request with the same idempotency key is still running.',
      422: 'The idempotency key was used for a different request.',
    },
  );
}

async function runOnce(
  context: MiddlewareContext,
  next: () => Promise<Reply>,
  { key, policy }: { key: string; policy: Policy },
): Promise<Reply> {
  const store = inject(IDEMPOTENCY_STORE);
  const scoped = scopedKey(context, key);
  const fingerprint = fingerprintOf(context);
  const held = await store.claim(scoped, fingerprint, policy.lockTimeout);
  if (held !== undefined) {
    return answerHeld(held, fingerprint);
  }

  let response: Reply;
  try {
    response = await next();
  } catch (error) {
    await store.release(scoped);
    throw error;
  }
  const kept = keep(context, response);
  await (kept === undefined
    ? store.release(scoped)
    : store.complete(
        scoped,
        { state: 'done', fingerprint, response: kept },
        policy.ttl,
      ));
  return response;
}

function scopedKey(context: MiddlewareContext, key: string): string {
  const caller = principal({ optional: true });
  const who = caller === undefined ? '' : `${caller.strategy}:${caller.id}`;
  return `${context.route.method} ${context.route.path}|${who}|${key}`;
}

function fingerprintOf({ request }: MiddlewareContext): string {
  return createHash('sha256')
    .update(`${request.method} ${request.path}?${request.queryString}`)
    .digest('base64url');
}

function answerHeld(record: IdempotencyRecord, fingerprint: string): Reply {
  if (record.fingerprint !== fingerprint) {
    return refuse(
      new HttpError(
        422,
        'The idempotency key was used for a different request.',
        {
          code: 'idempotency_key_reused',
        },
      ),
    );
  }
  if (record.state === 'running') {
    return refuse(
      conflict('A request with the same idempotency key is still running.', {
        code: 'idempotency_key_in_use',
        headers: { 'retry-after': '1' },
      }),
    );
  }
  const { status, headers, cookies, body } = record.response;
  return new Reply(
    status,
    body === undefined ? undefined : Buffer.from(body, 'base64'),
    {
      headers: { ...headers, 'idempotency-replayed': 'true' },
      cookies,
    },
  );
}

function keep(
  context: MiddlewareContext,
  response: Reply,
): IdempotentResponse | undefined {
  if (response.status >= 500 || TRY_AGAIN.has(response.status)) {
    return undefined;
  }
  const route =
    context instanceof MiddlewareContextImpl
      ? context.compiledRoute
      : undefined;
  const encoded = encodeReply(response, route);
  if (encoded === undefined) {
    return undefined;
  }
  return {
    status: response.status,
    headers: encoded.headers,
    cookies: response.cookies,
    ...(encoded.payload === undefined
      ? {}
      : { body: Buffer.from(encoded.payload).toString('base64') }),
  };
}

function invalidKey(header: string): HttpError {
  return badRequest(
    `The ${header} header must be 1 to 255 visible characters.`,
    {
      code: 'invalid_idempotency_key',
    },
  );
}

function missingKey(header: string): HttpError {
  return badRequest(`This request needs an ${header} header.`, {
    code: 'idempotency_key_required',
  });
}

function refuse(error: HttpError): Reply {
  return errorReply(error);
}
