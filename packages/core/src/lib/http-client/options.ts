import type { Duration } from '../config/settings-schema.js';
import type { StandardSchemaV1 } from '../config/standard-schema.js';
import { InjectionToken } from '../di/token.js';

/** A value in a query string. Arrays repeat the parameter. */
export type QueryValue = string | number | boolean;

/** Headers sent with every request, or a function that returns them, such as for a token that changes. */
export type HttpClientHeaders =
  | Readonly<Record<string, string>>
  | (() =>
      | Readonly<Record<string, string>>
      | Promise<Readonly<Record<string, string>>>);

/** Stops calling a failing service for a while. Failures are timeouts, network errors and 5xx responses, counted per attempt. */
export interface CircuitBreakerOptions {
  /** Set false to turn the breaker off, such as from the configuration. Defaults to true. */
  enabled?: boolean;
  /** Failed attempts in a row that open the circuit. Defaults to 5. */
  failures?: number;
  /** How long the circuit stays open before one request is let through to probe the service. Defaults to 30s. */
  resetAfter?: Duration;
}

/** Limits how many requests a client has out at once. The rest wait, first come, first served. */
export interface ConcurrencyOptions {
  /**
   * Requests out at once, in this process. Each attempt counts until its
   * body is read, or until its headers arrive with `request()`. A wait
   * before a retry does not count.
   */
  max: number;
  /** Requests that may wait. Past it they fail at once, with `kind: 'overloaded'`. Defaults to 1000. */
  queue?: number;
  /** How long a request waits before it fails with `kind: 'overloaded'`, apart from `timeout`. `Infinity` waits for as long as it takes. Defaults to 30s. */
  queueTimeout?: Duration;
}

export interface HttpClientOptions {
  /** Names the client in logs, metrics and errors. Defaults to the host. */
  name?: string;
  /** Relative paths are resolved against it: `/users` on `https://api.example.com/v1` is `https://api.example.com/v1/users`. */
  baseUrl?: string;
  /** Sent with every request to the origin of `baseUrl`, or to any origin without one. Redirects follow the same rule. */
  headers?: HttpClientHeaders;
  /** Time allowed for each attempt, in milliseconds or a duration such as `'30s'`. `Infinity` disables it. Defaults to 10s. */
  timeout?: Duration;
  /** Times to retry a failed idempotent request. Defaults to 2. */
  retries?: number;
  /** Base of the exponential backoff between retries. Defaults to 200ms. */
  retryDelay?: Duration;
  /** Longest wait before a retry; a longer `Retry-After` is not waited for. Defaults to 10s. */
  maxRetryDelay?: Duration;
  /** Wait before each retry of a 429 that has no `Retry-After`. `maxRetryDelay` does not limit it. Defaults to the exponential backoff. */
  rateLimitDelay?: Duration;
  /** Replaces the global `fetch`. Defaults to `inject(FETCH)`. */
  fetch?: typeof fetch;
  /** Fails requests fast, with `kind: 'circuit_open'`, after repeated failures. Off unless given. */
  circuitBreaker?: CircuitBreakerOptions;
  /** Limits how many requests are out at once. Off unless set. */
  concurrency?: ConcurrencyOptions;
}

export interface HttpClientRequestOptions {
  /** Defaults to `GET`. */
  method?: string;
  /** Added to the URL's query string; `undefined` and `null` values are left out. */
  query?: Readonly<
    Record<string, QueryValue | readonly QueryValue[] | null | undefined>
  >;
  /** Added to the client's headers; `undefined` removes one. */
  headers?: Readonly<Record<string, string | undefined>>;
  /** Sent as JSON, with `content-type: application/json`. */
  json?: unknown;
  body?: RequestInit['body'];
  /** Aborts the request, and any wait before a retry, with the signal's reason. */
  signal?: AbortSignal;
  /** Overrides the client's `timeout`. */
  timeout?: Duration;
  /** Overrides the client's `retries`, for any method. */
  retries?: number;
  /** Retries a `POST` or `PATCH` as if it were idempotent. */
  idempotent?: boolean;
  /** Throw `HttpClientError` for a response that is not 2xx. Defaults to true. */
  throwOnError?: boolean;
}

export interface HttpClientJsonOptions<T> extends Omit<
  HttpClientRequestOptions,
  'method' | 'throwOnError'
> {
  /** Validates the response body; an invalid one throws `HttpClientError` with `kind: 'invalid_response'`. */
  schema?: StandardSchemaV1<unknown, T>;
}

/** The `fetch` that clients use. Provide another to fake upstream services in tests. */
export const FETCH = new InjectionToken<typeof fetch>('FETCH', {
  factory: () => (input, init) => globalThis.fetch(input, init),
});

export interface PreparedRequest {
  readonly client: string;
  readonly method: string;
  readonly url: URL;
  readonly target: string;
  readonly options: Omit<HttpClientRequestOptions, 'signal'>;
  readonly signal: AbortSignal | undefined;
  readonly timeout: number;
  readonly acceptJson: boolean;
}
