import { STATUS_CODES } from 'node:http';

import { Reply } from './reply.js';

export interface HttpErrorOptions extends ErrorOptions {
  /** Extra members for the problem details body, such as `{ field: 'email' }`. */
  details?: Record<string, unknown>;
  /** Response headers, such as `retry-after`. */
  headers?: Record<string, string>;
}

/**
 * Throw from a handler or middleware to send an error response. The body is
 * an RFC 9457 problem details object (`application/problem+json`):
 * `{ type, title, status, detail, ...details }`.
 */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  readonly details: Record<string, unknown> | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    readonly status: number,
    message?: string,
    options: HttpErrorOptions = {},
  ) {
    super(message ?? statusText(status), options);
    this.details = options.details;
    this.headers = options.headers;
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
export const conflict = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(409, message, options);
export const unprocessable = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(422, message, options);
export const tooManyRequests = (message?: string, options?: HttpErrorOptions) =>
  new HttpError(429, message, options);

export function statusText(status: number): string {
  return STATUS_CODES[status] ?? 'Unknown Status';
}

/** Replies made by `problem()`, which response schemas never reshape. */
const problems = new WeakSet<Reply>();

/** Whether `reply` is a problem details reply made by `problem()`. */
export function isProblem(reply: Reply): boolean {
  return problems.has(reply);
}

/** The problem details reply for an error status. */
export function problem(
  status: number,
  detail?: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Reply<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    type: 'about:blank',
    title: statusText(status),
    status,
  };
  if (detail !== undefined && detail !== body['title']) {
    body['detail'] = detail;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (!(key in body)) {
      body[key] = value;
    }
  }

  const reply = new Reply(status, body, {
    'content-type': 'application/problem+json',
  });
  for (const [name, value] of Object.entries(headers)) {
    reply.header(name, value);
  }
  problems.add(reply);
  return reply;
}

export function errorReply(error: HttpError): Reply<Record<string, unknown>> {
  return problem(error.status, error.message, error.details, error.headers);
}
