import { STATUS_CODES } from 'node:http';
import { inspect } from 'node:util';

import { InjectionToken, provide, type Provider } from '@tessellation/core';

import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

export interface HttpErrorOptions extends ErrorOptions {
  /** Extra members for the problem details body, such as `{ field: 'email' }`. */
  details?: Record<string, unknown>;
  /** Response headers, such as `retry-after`. */
  headers?: Record<string, string>;
  /** A machine-readable code, such as `order_not_found`. Defaults to the status title in snake case. */
  code?: string;
  /** A URI identifying the problem type (RFC 9457). Defaults to `about:blank`. */
  type?: string;
}

/**
 * An error sent to the client as RFC 9457 problem details. Anything else
 * thrown becomes a 500, unless an error mapper converts it.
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

  /** `error` if it is an `HttpError`, otherwise a 500 caused by it. */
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

export const badRequest = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(400, message, options);
export const unauthorized = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(401, message, options);
export const forbidden = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(403, message, options);
export const notFound = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(404, message, options);
export const methodNotAllowed = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(405, message, options);
export const conflict = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(409, message, options);
export const gone = (message?: string, options?: HttpErrorOptions): HttpError =>
  new HttpError(410, message, options);
export const unprocessable = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(422, message, options);
export const tooManyRequests = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(429, message, options);
export const internalError = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(500, message, options);
export const badGateway = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(502, message, options);
export const serviceUnavailable = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(503, message, options);
export const gatewayTimeout = (
  message?: string,
  options?: HttpErrorOptions,
): HttpError => new HttpError(504, message, options);

export function statusText(status: number): string {
  return STATUS_CODES[status] ?? 'Unknown Status';
}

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

interface ProblemEntry {
  readonly error: HttpError;
  readonly body: ProblemDetails;
}

const problems = new WeakMap<Reply, ProblemEntry>();

/** Whether `reply` is a problem details reply (made from an `HttpError`). */
export function isProblem(reply: Reply): boolean {
  return problems.has(reply);
}

/** The `HttpError` an error reply was made from. */
export function replyError(reply: Reply): HttpError | undefined {
  return problems.get(reply)?.error;
}

/** The problem details reply for an error status. */
export function problem(
  status: number,
  detail?: string,
  options?: HttpErrorOptions,
): Reply<ProblemDetails> {
  return errorReply(new HttpError(status, detail, options));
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
  problems.set(reply, { error, body });
  return reply;
}

export function identifyProblem(
  reply: Reply,
  request: HttpRequest,
  traceId: string | undefined,
): void {
  const body = problems.get(reply)?.body;
  if (body === undefined) {
    return;
  }
  body.instance ??= request.path;
  if (request.id !== undefined) {
    body.requestId ??= request.id;
  }
  if (traceId !== undefined) {
    body.traceId ??= traceId;
  }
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
    const cause = describeCause(current, exposeInternal);
    if (cause === undefined) {
      break;
    }
    causes.push(cause);
    current = current instanceof Error ? current.cause : undefined;
  }
  return causes;
}

/** A cause as listed to clients; internal causes only when exposed. */
function describeCause(
  cause: unknown,
  exposeInternal: boolean,
): ProblemCause | undefined {
  if (cause instanceof HttpError) {
    return { status: cause.status, code: cause.code, detail: cause.message };
  }
  if (!exposeInternal) {
    return undefined;
  }
  if (cause instanceof Error) {
    return { name: cause.name, detail: cause.message };
  }
  return {
    name: typeof cause,
    detail: typeof cause === 'string' ? cause : inspect(cause),
  };
}

/** Converts a thrown error to an `HttpError`, or returns undefined to pass. */
export type ErrorMapper = (
  error: unknown,
  request: HttpRequest,
) => HttpError | undefined;

/**
 * Maps errors of one class to an `HttpError`.
 *
 * ```ts
 * provideErrorMappers(mapError(OutOfStock, (error) => conflict(error.message)));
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

/** Registers error mappers. */
export function provideErrorMappers(...mappers: ErrorMapper[]): Provider[] {
  return mappers.map((mapper) =>
    provide(HTTP_ERROR_MAPPERS, { useValue: mapper, multi: true }),
  );
}

/** Converts anything thrown to an `HttpError`, through `mappers`, else a 500. */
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
    } catch (caughtError) {
      return new HttpError(500, 'An error mapper failed.', {
        cause: new AggregateError(
          [caughtError, error],
          'An error mapper failed.',
        ),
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
