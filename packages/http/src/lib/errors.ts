import { STATUS_CODES } from 'node:http';

import { InjectionToken, provide, type Provider } from '@tessellation/core';

import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

export interface HttpErrorOptions extends ErrorOptions {
  /**
   * Extra members for the problem details body, such as `{ field: 'email' }`.
   * They cannot replace the standard members (`type`, `status`, `code`, ...).
   */
  details?: Record<string, unknown>;
  /** Response headers, such as `retry-after`. */
  headers?: Record<string, string>;
  /**
   * A stable, machine-readable code clients can branch on, such as
   * `order_not_found`. Defaults to the status in snake case (`not_found`).
   */
  code?: string;
  /** A URI identifying the problem type (RFC 9457). Defaults to `about:blank`. */
  type?: string;
}

/**
 * The one error type that reaches clients. Throw it (or a helper such as
 * `notFound()`) anywhere while handling a request: in a handler, middleware,
 * a service, a request-scoped provider. Anything else thrown is wrapped in a
 * 500 `HttpError`, unless an error mapper turns it into one first.
 *
 * Every error is sent as RFC 9457 problem details
 * (`application/problem+json`), the same shape everywhere:
 *
 * ```json
 * {
 *   "type": "about:blank",
 *   "title": "Not Found",
 *   "status": 404,
 *   "code": "order_not_found",
 *   "detail": "No order 42.",
 *   "instance": "/orders/42",
 *   "requestId": "4bf92f35-...",
 *   "causes": [{ "status": 503, "code": "service_unavailable", "detail": "..." }]
 * }
 * ```
 *
 * Pass `cause` to chain errors: `HttpError` causes are listed in `causes`.
 * Other causes (internal failures) are logged, and listed only with
 * `http.errors.exposeInternal`.
 */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  readonly code: string;
  readonly type: string;
  readonly details: Record<string, unknown> | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    readonly status: number,
    message?: string,
    options: HttpErrorOptions = {},
  ) {
    super(message ?? statusText(status), options);
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError(
        `An HttpError needs a status from 400 to 599, not ${String(status)}.`,
      );
    }
    this.code = options.code ?? defaultCode(status);
    this.type = options.type ?? 'about:blank';
    this.details = options.details;
    this.headers = options.headers;
  }

  /**
   * `error` if it is an `HttpError`; otherwise a 500 `HttpError` whose cause
   * is `error`, so the original stays in the chain for logs.
   */
  static from(error: unknown): HttpError {
    if (error instanceof HttpError) {
      return error;
    }
    return new HttpError(
      500,
      'An unexpected error occurred while handling the request.',
      { cause: error, code: 'internal_error' },
    );
  }
}

export const badRequest = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(400, message, options);
export const unauthorized = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(401, message, options);
export const forbidden = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(403, message, options);
export const notFound = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(404, message, options);
export const methodNotAllowed = (
  message?: string,
  options?: HttpErrorOptions,
) => new HttpError(405, message, options);
export const conflict = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(409, message, options);
export const gone = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(410, message, options);
export const unprocessable = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(422, message, options);
export const tooManyRequests = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(429, message, options);
export const internalError = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(500, message, options);
export const badGateway = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(502, message, options);
export const serviceUnavailable = (
  message?: string,
  options?: HttpErrorOptions,
) => new HttpError(503, message, options);
export const gatewayTimeout = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(504, message, options);

export function statusText(status: number): string {
  return STATUS_CODES[status] ?? 'Unknown Status';
}

/** `Not Found` → `not_found`. */
function defaultCode(status: number): string {
  return statusText(status)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/** One link in a problem's `causes`. */
export interface ProblemCause {
  /** For `HttpError` causes. */
  status?: number;
  code?: string;
  /** The error's class name, for internal errors (with `exposeInternal`). */
  name?: string;
  detail: string;
}

/** The body of every error response. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  /** The request path. */
  instance?: string;
  requestId?: string;
  traceId?: string;
  /** Validation problems, for 400 responses to invalid requests. */
  issues?: { in: string; path: string; message: string }[];
  /** The error's causes, outermost first. */
  causes?: ProblemCause[];
  [member: string]: unknown;
}

export interface ErrorReplyOptions {
  /** List causes that are not `HttpError`s (their class name and message). */
  exposeInternal?: boolean;
}

const MAX_CAUSES = 10;
const STANDARD_MEMBERS = new Set([
  'type',
  'title',
  'status',
  'code',
  'detail',
  'instance',
  'requestId',
  'traceId',
  'causes',
]);

/** Problem replies, which response schemas never reshape, and their errors. */
const problems = new WeakMap<Reply, HttpError>();

/** Whether `reply` is a problem details reply (made from an `HttpError`). */
export function isProblem(reply: Reply): boolean {
  return problems.has(reply);
}

/**
 * The `HttpError` an error reply was made from. Middleware can use it on the
 * reply `next()` resolves to, for example to report failures with their
 * causes.
 */
export function replyError(reply: Reply): HttpError | undefined {
  return problems.get(reply);
}

/** The problem details reply for an error status. */
export function problem(
  status: number,
  detail?: string,
  extra?: Record<string, unknown>,
  headers?: Record<string, string>,
): Reply<ProblemDetails> {
  return errorReply(
    new HttpError(status, detail, {
      ...(extra === undefined ? {} : { details: extra }),
      ...(headers === undefined ? {} : { headers }),
    }),
  );
}

/** The problem details reply for an error. */
export function errorReply(
  error: HttpError,
  options: ErrorReplyOptions = {},
): Reply<ProblemDetails> {
  const body: ProblemDetails = {
    type: error.type,
    title: statusText(error.status),
    status: error.status,
    code: error.code,
    detail: error.message,
  };
  for (const [key, value] of Object.entries(error.details ?? {})) {
    if (!STANDARD_MEMBERS.has(key) && value !== undefined) {
      body[key] = value;
    }
  }
  const causes = causeChain(error, options.exposeInternal ?? false);
  if (causes.length > 0) {
    body.causes = causes;
  }

  const reply = new Reply(error.status, body, {
    'content-type': 'application/problem+json',
  });
  for (const [name, value] of Object.entries(error.headers ?? {})) {
    reply.header(name, value);
  }
  problems.set(reply, error);
  return reply;
}

/** Adds what identifies this occurrence: the path, request id and trace id. */
export function identifyProblem(
  reply: Reply,
  request: HttpRequest,
  traceId: string | undefined,
): void {
  if (!problems.has(reply)) {
    return;
  }
  const body = reply.body as ProblemDetails;
  body.instance ??= request.path;
  if (request.id !== undefined) {
    body.requestId ??= request.id;
  }
  if (traceId !== undefined) {
    body.traceId ??= traceId;
  }
  // Keep the chain last, after the identifying members, for readability.
  if (body.causes !== undefined) {
    const { causes } = body;
    delete body.causes;
    body.causes = causes;
  }
}

function causeChain(error: HttpError, exposeInternal: boolean): ProblemCause[] {
  const causes: ProblemCause[] = [];
  const seen = new Set<unknown>([error]);
  let current: unknown = error.cause;
  while (current !== undefined && !seen.has(current)) {
    if (causes.length === MAX_CAUSES) {
      causes.push({ detail: 'More causes were left out.' });
      break;
    }
    seen.add(current);
    if (current instanceof HttpError) {
      causes.push({
        status: current.status,
        code: current.code,
        detail: current.message,
      });
    } else if (exposeInternal) {
      causes.push(
        current instanceof Error
          ? { name: current.name, detail: current.message }
          : { name: typeof current, detail: String(current) },
      );
    } else {
      // Internal failures can carry secrets (queries, hosts, file paths):
      // they stay in the logs, which the request id points to.
      break;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return causes;
}

/**
 * Turns an error your code throws into an `HttpError`, or returns undefined to
 * leave it to the next mapper. Unmapped errors become 500s.
 */
export type ErrorMapper = (
  error: unknown,
  request: HttpRequest,
) => HttpError | undefined;

/**
 * Maps errors of one class, such as a domain error, to an `HttpError`. The
 * original error becomes the `HttpError`'s cause unless it sets its own.
 *
 * ```ts
 * provideErrorMappers(
 *   mapError(OrderNotFound, (error) => notFound(`No order ${error.id}.`, { code: 'order_not_found' })),
 *   mapError(OutOfStock, (error) => conflict(error.message, { code: 'out_of_stock' })),
 * );
 * ```
 */
export function mapError<E>(
  type: abstract new (...args: never[]) => E,
  map: (error: E, request: HttpRequest) => HttpError,
): ErrorMapper {
  return (error, request) =>
    error instanceof type ? map(error, request) : undefined;
}

/** Error mappers, tried in order for errors that are not `HttpError`s. */
export const HTTP_ERROR_MAPPERS = new InjectionToken<ErrorMapper[]>(
  'HTTP_ERROR_MAPPERS',
);

/** Registers error mappers, such as for a module's domain errors. */
export function provideErrorMappers(...mappers: ErrorMapper[]): Provider[] {
  return mappers.map((mapper) =>
    provide(HTTP_ERROR_MAPPERS, { useValue: mapper, multi: true }),
  );
}

/**
 * Turns anything thrown into an `HttpError`: `HttpError`s as they are, others
 * through the first mapper that accepts them, else a 500. A mapper's result
 * keeps the original error as its cause.
 */
export function toHttpError(
  error: unknown,
  request: HttpRequest,
  mappers: readonly ErrorMapper[],
): HttpError {
  if (error instanceof HttpError) {
    return error;
  }
  for (const mapper of mappers) {
    let mapped: HttpError | undefined;
    try {
      mapped = mapper(error, request);
    } catch (failure) {
      return new HttpError(500, 'An error mapper failed.', {
        cause: new AggregateError([failure, error], 'An error mapper failed.'),
        code: 'internal_error',
      });
    }
    if (mapped !== undefined) {
      if (!(mapped instanceof HttpError)) {
        return new HttpError(500, 'An error mapper failed.', {
          cause: new TypeError(
            'An error mapper returned something other than an HttpError.',
            { cause: error },
          ),
          code: 'internal_error',
        });
      }
      if (mapped.cause === undefined && mapped !== error) {
        Object.defineProperty(mapped, 'cause', {
          value: error,
          writable: true,
          configurable: true,
        });
      }
      return mapped;
    }
  }
  return HttpError.from(error);
}
