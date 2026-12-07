import { STATUS_CODES } from 'node:http';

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

export function asHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) {
    return error;
  }
  return new HttpError(
    500,
    'An unexpected error occurred while handling the request.',
    { cause: error, code: 'internal_error' },
  );
}
