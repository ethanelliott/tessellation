import type { StandardSchemaIssue } from '../config/standard-schema.js';

/**
 * Why a request failed: `status` (a response that is not 2xx), `timeout`,
 * `network` (no response), or `invalid_response` (a body that is not JSON or
 * does not match the schema).
 */
export type HttpClientErrorKind =
  'status' | 'timeout' | 'network' | 'invalid_response';

interface HttpClientErrorDetails {
  readonly kind: HttpClientErrorKind;
  readonly client: string;
  readonly method: string;
  readonly url: string;
  readonly retryable: boolean;
  readonly status?: number;
  readonly body?: string;
  readonly retryAfter?: number;
  readonly issues?: readonly StandardSchemaIssue[];
  readonly cause?: unknown;
}

/** A request made with `HttpClient` failed. */
export class HttpClientError extends Error {
  override readonly name = 'HttpClientError';
  readonly kind: HttpClientErrorKind;
  /** The client's name. */
  readonly client: string;
  readonly method: string;
  /** The URL without its query string, which may hold secrets. */
  readonly url: string;
  /** Whether the client would retry it, if allowed. */
  readonly retryable: boolean;
  /** The response status, for `kind: 'status'`. */
  readonly status: number | undefined;
  /** The start of the response body, for `kind: 'status'`. */
  readonly body: string | undefined;
  /** Milliseconds the server asked to wait, from `Retry-After`. */
  readonly retryAfter: number | undefined;
  /** Schema issues, for an invalid response. */
  readonly issues: readonly StandardSchemaIssue[] | undefined;

  constructor(message: string, details: HttpClientErrorDetails) {
    super(
      message,
      details.cause === undefined ? undefined : { cause: details.cause },
    );
    this.kind = details.kind;
    this.client = details.client;
    this.method = details.method;
    this.url = details.url;
    this.retryable = details.retryable;
    this.status = details.status;
    this.body = details.body;
    this.retryAfter = details.retryAfter;
    this.issues = details.issues;
  }
}
