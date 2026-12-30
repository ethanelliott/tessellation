import { createHash } from 'node:crypto';

import {
  currentSignal,
  inject,
  InjectionToken,
  interruptible,
  settings,
  uninterruptible,
} from '@tessellation/core';
import { tenantKey } from '@tessellation/core/integration';

import { annotate } from './annotate.js';
import { principal } from './auth/strategy.js';
import type { CompiledRoute } from './compile.js';
import { documentErrors } from './documented-errors.js';
import { badRequest, conflict, HttpError } from './errors.js';
import { holdKey } from './idempotency-hold.js';
import { encodeReply } from './payload.js';
import { errorReply } from './problem-details.js';
import { Reply } from './reply.js';
import { MiddlewareContextImpl } from './request-scope.js';
import type { HttpRequest } from './request.js';
import type { Middleware, MiddlewareContext } from './routes.js';
import { SETS_TENANT } from './tenancy.js';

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
  /**
   * Stores `record` under `key` for `ttlMs`, whatever it holds: the response,
   * or that the request is still running, to go on holding the key.
   */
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
  readonly bytes: number;
}

/** Limits of a `MemoryIdempotencyStore`. */
export interface MemoryIdempotencyOptions {
  /** Keys to hold before dropping the oldest. Defaults to 10,000. */
  maxKeys?: number;
  /**
   * How much the responses may take up before the oldest are dropped, such as
   * `64mb`. A larger response is not kept. Defaults to `100mb`.
   */
  maxSize?: settings.Size;
}

/** Keeps idempotency keys and responses in this process, dropping the oldest past `maxKeys` or `maxSize`. */
export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly maxKeys: number;
  private readonly maxSize: number;
  private bytes = 0;

  constructor({
    maxKeys = 10_000,
    maxSize = '100mb',
  }: MemoryIdempotencyOptions = {}) {
    this.maxKeys = maxKeys;
    this.maxSize = settings.toBytes(maxSize, 'MemoryIdempotencyStore maxSize');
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
    this.remove(key);
    return Promise.resolve();
  }

  private store(key: string, record: IdempotencyRecord, ttlMs: number): void {
    this.remove(key);
    const bytes = sizeOf(record);
    if (bytes > this.maxSize) {
      return;
    }
    this.entries.set(key, { record, expiresAt: Date.now() + ttlMs, bytes });
    this.bytes += bytes;
    for (const [oldest, entry] of this.entries) {
      const tooMany = this.entries.size > this.maxKeys;
      if (!tooMany && this.bytes <= this.maxSize) {
        break;
      }
      if (tooMany || entry.bytes > 0) {
        this.remove(oldest);
      }
    }
  }

  private remove(key: string): void {
    this.bytes -= this.entries.get(key)?.bytes ?? 0;
    this.entries.delete(key);
  }
}

function sizeOf(record: IdempotencyRecord): number {
  if (record.state === 'running') {
    return 0;
  }
  const { body = '', headers, cookies } = record.response;
  return body.length + JSON.stringify([headers, cookies]).length;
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
  /**
   * How long a key stays held after the instance that runs its request is
   * gone. While the request runs, it holds its key however long it takes.
   * Defaults to `1m`.
   */
  lockTimeout?: settings.Duration;
  /** The request header carrying the key. Defaults to `idempotency-key`. */
  header?: string;
  /**
   * Refuse a key reused with a different body, besides a different method,
   * path or query. Defaults to true. Set false when a retry of the same
   * request may differ, as with a timestamp in it. Bodies streamed with
   * `upload()` are never compared.
   */
  compareBody?: boolean;
}

const REPLAYS = Symbol('replays');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TRY_AGAIN = new Set([408, 425, 429, 499]);
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

interface Policy {
  readonly ttl: number;
  readonly lockTimeout: number;
  readonly header: string;
  readonly required: boolean;
  readonly compareBody: boolean;
}

/**
 * Makes retries of a write safe: the first request with an `Idempotency-Key`
 * header runs, and later ones with the same key get its response again,
 * marked `idempotency-replayed: true`, without running the handler. A retry
 * that arrives while the first is still running gets 409; a key reused for a
 * different method, path, query or body gets 422. Keys are scoped to the route,
 * the authenticated principal and the tenant. Responses that ask for another
 * try (408, 425, 429, 499 and 5xx), and streamed or file responses, are not kept,
 * so those requests run again.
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
    compareBody: options.compareBody ?? true,
  };

  const middleware = documentErrors(
    (context, next) => {
      const { request } = context;
      const key = request.header(policy.header);
      if (SAFE_METHODS.has(request.method)) {
        return next();
      }
      if (key === undefined) {
        return policy.required ? refuse(missingKey(policy.header)) : next();
      }
      if (!KEY_PATTERN.test(key)) {
        return refuse(invalidKey(policy.header));
      }
      const signal = currentSignal();
      const run =
        signal === undefined
          ? next
          : (): Promise<Reply> => interruptible(signal, next);
      return uninterruptible(() => runOnce(context, run, { key, policy }));
    },
    {
      400: `The ${policy.header} header is missing or invalid.`,
      409: 'A request with the same idempotency key is still running.',
      422: 'The idempotency key was used for a different request.',
    },
  );
  return annotate(middleware, { [REPLAYS]: true });
}

export function checkIdempotent(
  route: string,
  middleware: readonly Middleware[],
): void {
  const first = middleware.findIndex((entry) => REPLAYS in entry);
  if (
    first !== -1 &&
    middleware.slice(first).some((entry) => SETS_TENANT in entry)
  ) {
    throw new Error(
      `${route} would replay one tenant's responses to another: list idempotent() after tenancy().`,
    );
  }
}

async function runOnce(
  context: MiddlewareContext,
  next: () => Promise<Reply>,
  { key, policy }: { key: string; policy: Policy },
): Promise<Reply> {
  const store = inject(IDEMPOTENCY_STORE);
  const scoped = scopedKey(context, key);
  const fingerprint = await fingerprintOf(context, policy);
  const held = await store.claim(scoped, fingerprint, policy.lockTimeout);
  if (held !== undefined) {
    return answerHeld(held, fingerprint);
  }

  const stopHolding = holdKey(store, {
    key: scoped,
    fingerprint,
    lockTimeout: policy.lockTimeout,
  });
  let response: Reply;
  try {
    response = await next();
  } catch (error) {
    await stopHolding();
    await store.release(scoped);
    throw error;
  }
  const kept = keep(context, response);
  await stopHolding();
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
  const scoped = `${context.route.method} ${context.route.path}|${who}|${key}`;
  const tenant = tenantKey();
  return tenant === false
    ? scoped
    : `tenant ${JSON.stringify(tenant)}|${scoped}`;
}

async function fingerprintOf(
  context: MiddlewareContext,
  { compareBody }: Policy,
): Promise<string> {
  const { request } = context;
  const target = digest(
    `${request.method} ${request.path}?${request.queryString}`,
  );
  const streamed = compiledRouteOf(context)?.upload !== undefined;
  return compareBody && !streamed
    ? `${target}.${digest(comparable(await request.body(), request))}`
    : target;
}

function comparable(body: Uint8Array, request: HttpRequest): Uint8Array {
  const boundary = /^multipart\/.*;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(
    request.headers['content-type'] ?? '',
  );
  const marker = boundary?.[1] ?? boundary?.[2];
  return marker === undefined
    ? body
    : Buffer.from(
        Buffer.from(body).toString('latin1').replaceAll(marker, ''),
        'latin1',
      );
}

function digest(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('base64url');
}

function sameRequest(held: string, fingerprint: string): boolean {
  return (
    held === fingerprint ||
    fingerprint.startsWith(`${held}.`) ||
    held.startsWith(`${fingerprint}.`)
  );
}

function answerHeld(record: IdempotencyRecord, fingerprint: string): Reply {
  if (!sameRequest(record.fingerprint, fingerprint)) {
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
  const encoded = encodeReply(response, compiledRouteOf(context));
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

function compiledRouteOf(
  context: MiddlewareContext,
): CompiledRoute | undefined {
  return context instanceof MiddlewareContextImpl
    ? context.compiledRoute
    : undefined;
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
