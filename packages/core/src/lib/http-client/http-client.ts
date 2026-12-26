import { inject } from '../di/inject.js';
import { Logger } from '../logging/logger.js';
import type { Histogram } from '../metrics/metrics.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { type Span, traceHeaders, Tracer } from '../tracing/tracing.js';
import { errorMessage } from '../util/errors.js';
import { timerDelay } from '../util/timeout.js';
import { backoff, pause } from '../util/timing.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { type ConcurrencyLimit, concurrencyLimit } from './concurrency.js';
import { durationOption } from './duration-option.js';
import { failure, parseJson, statusError, validateBody } from './failures.js';
import { HttpClientError } from './http-client-error.js';
import {
  type CircuitBreakerOptions,
  FETCH,
  type HttpClientHeaders,
  type HttpClientJsonOptions,
  type HttpClientOptions,
  type HttpClientRequestOptions,
  type PreparedRequest,
} from './options.js';
import { followRedirects, type Sent } from './redirects.js';

const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

type ReadResponse<T> = (
  response: Response,
  request: PreparedRequest,
) => Promise<T>;

/**
 * Calls an HTTP API: timeouts, retries with backoff, trace propagation, a
 * span and a duration metric per attempt, and errors that say what failed.
 * Create it in an injection context, usually through `provideHttpClient()`.
 *
 * ```ts
 * const user = await inject(Users).get('/users/42', { schema: User });
 * ```
 */
export class HttpClient {
  /** Names the client in logs, metrics and errors. */
  readonly name: string;
  private readonly baseUrl: string | undefined;
  private readonly headers: HttpClientHeaders;
  private readonly timeout: number;
  private readonly retries: number;
  private readonly retryDelay: number;
  private readonly maxRetryDelay: number;
  private readonly fetch: typeof fetch;
  private readonly tracer = inject(Tracer);
  private readonly log = inject(Logger).child('http-client');
  private readonly durations: Histogram;
  private readonly breaker: CircuitBreaker | undefined;
  private readonly concurrency: ConcurrencyLimit | undefined;

  constructor(options: HttpClientOptions = {}) {
    this.baseUrl = options.baseUrl;
    this.name =
      options.name ??
      (options.baseUrl === undefined ? 'http' : new URL(options.baseUrl).host);
    this.headers = options.headers ?? {};
    this.timeout = durationOption(options.timeout, 'timeout') ?? 10_000;
    this.retries = options.retries ?? 2;
    this.retryDelay = durationOption(options.retryDelay, 'retryDelay') ?? 200;
    this.maxRetryDelay =
      durationOption(options.maxRetryDelay, 'maxRetryDelay') ?? 10_000;
    this.fetch = options.fetch ?? inject(FETCH);
    if (!Number.isInteger(this.retries) || this.retries < 0) {
      throw new TypeError(
        `HttpClient "${this.name}" needs retries of 0 or more, not ${String(options.retries)}.`,
      );
    }
    this.durations = inject(MetricsRegistry).histogram(
      'http_client_request_duration_seconds',
      'Outgoing HTTP request duration in seconds, per attempt.',
      { labels: ['client', 'method', 'status'], unit: 's' },
    );
    this.breaker = this.circuitBreaker(options.circuitBreaker);
    this.concurrency = concurrencyLimit(this.name, options.concurrency);
  }

  /**
   * Sends a request and returns the response once its headers arrive. The
   * timeout stops applying then, so the body can be streamed for as long as
   * it takes; `signal` still aborts it.
   */
  async request(
    path: string,
    options: HttpClientRequestOptions = {},
  ): Promise<Response> {
    return this.send(this.prepare(path, options, false), async (response) =>
      Promise.resolve(response),
    );
  }

  /** `GET`s JSON. An empty body is `undefined`. */
  async get<T = unknown>(
    path: string,
    options: HttpClientJsonOptions<T> = {},
  ): Promise<T> {
    return this.json('GET', path, options);
  }

  /** `POST`s and reads JSON. Not retried unless `idempotent` or `retries` is set. */
  async post<T = unknown>(
    path: string,
    options: HttpClientJsonOptions<T> = {},
  ): Promise<T> {
    return this.json('POST', path, options);
  }

  /** `PUT`s and reads JSON. */
  async put<T = unknown>(
    path: string,
    options: HttpClientJsonOptions<T> = {},
  ): Promise<T> {
    return this.json('PUT', path, options);
  }

  /** `PATCH`es and reads JSON. Not retried unless `idempotent` or `retries` is set. */
  async patch<T = unknown>(
    path: string,
    options: HttpClientJsonOptions<T> = {},
  ): Promise<T> {
    return this.json('PATCH', path, options);
  }

  /** `DELETE`s and reads JSON. */
  async delete<T = unknown>(
    path: string,
    options: HttpClientJsonOptions<T> = {},
  ): Promise<T> {
    return this.json('DELETE', path, options);
  }

  private async json<T>(
    method: string,
    path: string,
    { schema, ...options }: HttpClientJsonOptions<T>,
  ): Promise<T> {
    const request = this.prepare(path, { ...options, method }, true);
    const value = await this.send(request, async (response) => {
      const parsed = await parseJson(request, response);
      return schema === undefined
        ? parsed
        : validateBody(request, schema, parsed);
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- without a schema the caller names the response type, as with JSON.parse.
    return value as T;
  }

  private async send<T>(
    request: PreparedRequest,
    read: ReadResponse<T>,
  ): Promise<T> {
    const retries = this.retriesFor(request);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.inTurn(request, async () =>
          this.guarded(request, attempt, read),
        );
      } catch (error) {
        const delay =
          error instanceof HttpClientError &&
          attempt < retries &&
          this.breaker?.open !== true
            ? this.retryDelayFor(error, attempt)
            : undefined;
        if (delay === undefined) {
          throw error;
        }
        this.log.info('Retrying request', {
          client: this.name,
          method: request.method,
          url: request.target,
          attempt: attempt + 1,
          delayMs: Math.round(delay),
          reason: errorMessage(error),
        });
        await pause(delay, request.options.signal);
      }
    }
  }

  private prepare(
    path: string,
    options: HttpClientRequestOptions,
    acceptJson: boolean,
  ): PreparedRequest {
    if (options.json !== undefined && options.body != null) {
      throw new TypeError(
        `HttpClient "${this.name}": give a request json or body, not both.`,
      );
    }
    const url = this.resolve(path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined && item !== null) {
          url.searchParams.append(key, String(item));
        }
      }
    }
    return {
      client: this.name,
      method: (options.method ?? 'GET').toUpperCase(),
      url,
      target: `${url.origin}${url.pathname}`,
      options,
      timeout: durationOption(options.timeout, 'timeout') ?? this.timeout,
      acceptJson,
    };
  }

  private resolve(path: string): URL {
    if (/^[a-z][\d+.a-z-]*:/i.test(path)) {
      return new URL(path);
    }
    if (this.baseUrl === undefined) {
      throw new TypeError(
        `HttpClient "${this.name}" has no baseUrl to resolve "${path}" against.`,
      );
    }
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    return new URL(path.replace(/^\/+/, ''), base);
  }

  private retriesFor({ method, options }: PreparedRequest): number {
    if (options.body instanceof ReadableStream) {
      return 0;
    }
    if (options.retries !== undefined) {
      return options.retries;
    }
    return (options.idempotent ?? IDEMPOTENT.has(method)) ? this.retries : 0;
  }

  private retryDelayFor(
    error: HttpClientError,
    attempt: number,
  ): number | undefined {
    if (!error.retryable) {
      return undefined;
    }
    if (error.retryAfter !== undefined) {
      return error.retryAfter <= this.maxRetryDelay
        ? error.retryAfter
        : undefined;
    }
    return backoff(attempt, this.retryDelay, this.maxRetryDelay);
  }

  private circuitBreaker(
    options: CircuitBreakerOptions | undefined,
  ): CircuitBreaker | undefined {
    if (options === undefined || options.enabled === false) {
      return undefined;
    }
    const failures = options.failures ?? 5;
    if (!Number.isInteger(failures) || failures < 1) {
      throw new TypeError(
        `HttpClient "${this.name}" needs circuitBreaker.failures of 1 or more, not ${String(options.failures)}.`,
      );
    }
    return new CircuitBreaker({
      client: this.name,
      failures,
      resetAfter:
        durationOption(options.resetAfter, 'circuitBreaker.resetAfter') ??
        30_000,
      log: this.log,
      gauge: inject(MetricsRegistry).gauge(
        'http_client_circuit_open',
        'Whether a client stops sending requests after repeated failures: 1 open, 0 closed.',
        { labels: ['client'] },
      ),
    });
  }

  private async inTurn<T>(
    request: PreparedRequest,
    work: () => Promise<T>,
  ): Promise<T> {
    if (this.concurrency === undefined) {
      return work();
    }
    this.breaker?.refuseWhileOpen(request);
    return this.concurrency.run(request, work);
  }

  private async guarded<T>(
    request: PreparedRequest,
    attempt: number,
    read: ReadResponse<T>,
  ): Promise<T> {
    const { breaker } = this;
    if (breaker === undefined) {
      return this.attempt(request, attempt, read);
    }
    const admission = breaker.admit(request);
    try {
      const result = await this.attempt(request, attempt, read);
      breaker.succeeded(admission, result);
      return result;
    } catch (error) {
      breaker.failed(admission, error);
      throw error;
    }
  }

  private async attempt<T>(
    request: PreparedRequest,
    attempt: number,
    read: ReadResponse<T>,
  ): Promise<T> {
    const { method, url } = request;
    return this.tracer.span(
      `HTTP ${method}`,
      async (span) => {
        span.setAttribute('http.request.method', method);
        span.setAttribute('url.full', request.target);
        span.setAttribute('server.address', url.hostname);
        if (attempt > 0) {
          span.setAttribute('http.request.resend_count', attempt);
        }
        const started = performance.now();
        let outcome = 'aborted';
        try {
          const result = await this.exchange(request, span, read);
          outcome = String(span.attributes['http.response.status_code']);
          return result;
        } catch (error) {
          if (error instanceof HttpClientError) {
            outcome = error.status?.toString() ?? error.kind;
            span.setAttribute('error.type', outcome);
          }
          throw error;
        } finally {
          this.durations.observe((performance.now() - started) / 1000, {
            client: this.name,
            method,
            status: outcome,
          });
        }
      },
      { kind: 'client' },
    );
  }

  private async exchange<T>(
    request: PreparedRequest,
    span: Span,
    read: ReadResponse<T>,
  ): Promise<T> {
    const { options, timeout } = request;
    const controller = new AbortController();
    const signal =
      options.signal === undefined
        ? controller.signal
        : AbortSignal.any([options.signal, controller.signal]);
    const timer = Number.isFinite(timeout)
      ? setTimeout(() => {
          controller.abort(new Error('The request timed out.'));
        }, timerDelay(timeout))
      : undefined;

    try {
      const own = await this.defaultHeaders(request);
      const init = { ...initOf(request, own), signal };
      let response: Response;
      try {
        response = await followRedirects(
          this.fetch,
          { url: request.url, init },
          this.baseUrl === undefined ? [] : [...own.keys()],
        );
      } catch (error) {
        throw failure(request, error, controller.signal.aborted);
      }
      span.setAttribute('http.response.status_code', response.status);
      if (!response.ok && options.throwOnError !== false) {
        throw await statusError(request, response);
      }
      try {
        return await read(response, request);
      } catch (error) {
        throw error instanceof HttpClientError
          ? error
          : failure(request, error, controller.signal.aborted);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async defaultHeaders({ url }: PreparedRequest): Promise<Headers> {
    if (
      this.baseUrl !== undefined &&
      url.origin !== new URL(this.baseUrl).origin
    ) {
      return new Headers();
    }
    return new Headers(
      typeof this.headers === 'function' ? await this.headers() : this.headers,
    );
  }
}

function initOf(request: PreparedRequest, own: Headers): Sent['init'] {
  const { body, json } = request.options;
  return {
    method: request.method,
    headers: headersFor(request, own),
    body: json === undefined ? body : JSON.stringify(json),
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  };
}

function headersFor(request: PreparedRequest, own: Headers): Headers {
  const headers = new Headers(own);
  for (const [name, value] of Object.entries(request.options.headers ?? {})) {
    if (value === undefined) {
      headers.delete(name);
    } else {
      headers.set(name, value);
    }
  }
  if (request.options.json !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (request.acceptJson && !headers.has('accept')) {
    headers.set('accept', 'application/json');
  }
  for (const [name, value] of Object.entries(traceHeaders())) {
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
  return headers;
}
