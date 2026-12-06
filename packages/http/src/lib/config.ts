import { defineConfig, settings } from '@tessellation/core';

const path = settings.string(/^\/\S*$/, 'a path starting with "/"');

const httpShape = {
  /** Port to listen on. Defaults to 8080; 0 picks a free port. */
  port: settings.integer(0, 65_535),
  /** Interface to bind. Defaults to all interfaces. */
  host: settings.string(/\S/, 'a host name or address'),
  /**
   * `uws` (uWebSockets.js, fastest), `node` (`node:http`, no native code),
   * `auto` (the default: `uws` when it can be loaded, otherwise `node`) or
   * `none` (no socket; for tests using `HttpServer.request()`).
   */
  transport: settings.oneOf(['auto', 'uws', 'node', 'none']),
  /** Generate weak ETags and answer If-None-Match with 304. Defaults to false. */
  etag: settings.boolean(),
  /** Maximum request body size. Defaults to 1mb. */
  bodyLimit: settings.size(),
  /** Log every request at info level. Defaults to false. */
  accessLog: settings.boolean(),
  /**
   * How long idle keep-alive connections stay open (node transport). Defaults
   * to 65s: longer than load balancers' idle timeouts (60s on AWS ALB), so
   * the server never closes a connection the balancer is about to reuse,
   * which shows up as intermittent 502s.
   */
  keepAliveTimeout: settings.duration(),
  /** How long a client may take to send request headers (node transport). Defaults to 66s. */
  headersTimeout: settings.duration(),
  /**
   * How long a client may take to send a whole request, body included
   * (node transport). Defaults to 5m, as in Node.js; raise it for large
   * uploads on slow networks, or set 0 to turn it off.
   */
  receiveTimeout: settings.duration(),
  /** Proxies in front of the server (such as an ingress), for client IPs. Defaults to 0. */
  trustProxy: settings.integer(0, 10),
  /** Answer 503 and abort the request's signal after this long. Off by default. */
  requestTimeout: settings.duration(),
  /**
   * On shutdown, how long to wait for in-flight requests before aborting
   * their signals. Defaults to 5s; keep it below `application.shutdownTimeout`.
   */
  drainTimeout: settings.duration(),
  requestId: settings.nested({
    /** Tag requests and their logs with an id. Defaults to true. */
    enabled: settings.boolean(),
    /** Header read (when valid) and returned. Defaults to x-request-id. */
    header: settings.string(/^[\w-]+$/, 'a header name'),
  }),
  compression: settings.nested({
    /** Compress responses. Defaults to false (often done by the ingress). */
    enabled: settings.boolean(),
    /** Smallest body worth compressing. Defaults to 1kb. */
    threshold: settings.size(),
    /** Encodings offered, most preferred first. Defaults to zstd, br, gzip. */
    encodings: settings.list(settings.oneOf(['zstd', 'br', 'gzip'])),
  }),
  securityHeaders: settings.nested({
    /** Add security headers to every response. Defaults to true. */
    enabled: settings.boolean(),
    /** Enables strict-transport-security with this max-age, such as 180d. */
    hsts: settings.duration(),
    frameOptions: settings.oneOf(['DENY', 'SAMEORIGIN']),
    referrerPolicy: settings.string(
      /^[\w-]+(,\s*[\w-]+)*$/,
      'a referrer policy',
    ),
    contentSecurityPolicy: settings.string(/\S/, 'a content security policy'),
  }),
  rateLimit: settings.nested({
    /** Requests per window for every route; off unless set. */
    limit: settings.integer(1, 1_000_000_000),
    /** Window length. Defaults to 1m. */
    window: settings.duration(),
    /** Count by this header (such as x-api-key) instead of the client IP. */
    keyHeader: settings.string(/^[\w-]+$/, 'a header name'),
  }),
  cors: settings.nested({
    /** Allowed origins; CORS is off when empty. Exact, `https://*.example.com` or `*`. */
    origins: settings.list(
      settings.string(
        /^(\*|https?:\/\/\S+)$/,
        'an origin such as https://app.example.com, or *',
      ),
    ),
    methods: settings.list(settings.string(/^[A-Z]+$/, 'an upper-case method')),
    allowedHeaders: settings.list(settings.string(/^[\w-]+$/, 'a header name')),
    exposedHeaders: settings.list(settings.string(/^[\w-]+$/, 'a header name')),
    credentials: settings.boolean(),
    /** How long browsers may cache preflight responses, such as 10m. */
    maxAge: settings.duration(),
  }),
  errors: settings.nested({
    /**
     * List internal causes (class name and message of errors that are not
     * HttpErrors) in error responses. Defaults to false; they can reveal
     * queries, hosts or paths, so enable it in development only.
     */
    exposeInternal: settings.boolean(),
  }),
  websocket: settings.nested({
    /** Largest accepted message. Defaults to 64kb. */
    maxPayload: settings.size(),
    /**
     * Close connections whose client stops answering (pings are sent, so
     * live clients do) after about this long. Defaults to 2m; 0 disables.
     * uWebSockets.js rounds it to whole seconds, at least 8.
     */
    idleTimeout: settings.duration(),
  }),
  docs: settings.nested({
    /** Serve Swagger UI and the OpenAPI document. Defaults to true. */
    enabled: settings.boolean(),
    /** Where Swagger UI is served. Defaults to /docs. */
    path,
    title: settings.string(),
    version: settings.string(),
    description: settings.string(),
  }),
};

/** Settings under the `http` config section. */
export type HttpSettings = settings.Settings<typeof httpShape>;

/**
 * The `http` config section, registered by `provideHttp()`. Its values take
 * precedence over the options passed in code.
 *
 * ```yaml
 * http:
 *   port: ${env:PORT:-8080}
 *   bodyLimit: 5mb
 *   docs:
 *     enabled: false
 * ```
 */
export const HttpConfig = defineConfig('http', settings.schema(httpShape));
