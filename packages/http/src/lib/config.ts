import { defineConfig, settings } from '@tessellation/core';

const path = settings.string(/^\/\S*$/, 'a path starting with "/"');

const httpShape = {
  /** Port to listen on; 0 picks a free port. */
  port: settings.integer(0, 65_535).default(8080),
  /** Interface to bind. Defaults to all interfaces. */
  host: settings.string(/\S/, 'a host name or address'),
  /** `auto` (`node` with `tls`, else `bun` on Bun, else `uws` if it loads, else `node`), `uws`, `node`, `bun` (`Bun.serve`, on Bun only) or `none` (no socket). */
  transport: settings
    .oneOf(['auto', 'uws', 'node', 'bun', 'none'])
    .default('auto'),
  /** Serves HTTPS on `port` instead of HTTP. */
  tls: settings.nested({
    /** PEM file with the certificate, followed by any intermediate ones. */
    certFile: settings.string(/\S/, 'a file path'),
    /** PEM file with the certificate's private key. */
    keyFile: settings.string(/\S/, 'a file path'),
    /** Decrypts the private key, if it is encrypted. */
    passphrase: settings.secret(),
    /** Offer HTTP/2 as well as HTTP/1.1 (node transport). */
    http2: settings.boolean().default(true),
    /** How often to look for a renewed certificate in the files (node transport); 0 disables. */
    reloadInterval: settings.duration().default('1m'),
  }),
  /** Generate weak ETags and answer If-None-Match with 304. */
  etag: settings.boolean().default(false),
  /** Maximum request body size. */
  bodyLimit: settings.size().default('1mb'),
  /** Log every request at info level. */
  accessLog: settings.boolean().default(false),
  /** How long idle keep-alive connections stay open (node and bun transports). */
  keepAliveTimeout: settings.duration().default('65s'),
  /** How long a client may take to send request headers (node transport). */
  headersTimeout: settings.duration().default('66s'),
  /** How long a client may take to send a whole request (node transport), or its body once read (bun transport); 0 disables. */
  receiveTimeout: settings.duration().default('5m'),
  /** How long a client may stop reading a response before its connection is closed (node transport, and streams on bun); 0 disables. */
  sendTimeout: settings.duration().default('1m'),
  /**
   * Where clients reach the server, such as `https://example.com`: what
   * `publicUrl()` puts before a path.
   */
  publicUrl: settings.string(
    /^https?:\/\/[^/?#]+$/,
    'an origin such as https://example.com',
  ),
  /** Proxies in front of the server, trusted for client IPs. */
  trustProxy: settings.integer(0, 10).default(0),
  /**
   * Answer 503 and abort the request's signal when a handler takes longer
   * than this; 0 disables. Routes streaming an `upload()` body are not timed.
   */
  requestTimeout: settings.duration().default('30s'),
  /** On shutdown, how long to wait for in-flight requests before aborting them. */
  drainTimeout: settings.duration().default('5s'),
  requestId: settings
    .nested({
      /** Tag requests and their logs with an id. */
      enabled: settings.boolean().default(true),
      /** Header read (when valid) and returned. */
      header: settings
        .string(/^[\w-]+$/, 'a header name')
        .default('x-request-id'),
    })
    .default({}),
  compression: settings
    .nested({
      /** Compress responses. */
      enabled: settings.boolean().default(false),
      /** Smallest body worth compressing. */
      threshold: settings.size().default('1kb'),
      /** Encodings offered, most preferred first. */
      encodings: settings
        .list(settings.oneOf(['zstd', 'br', 'gzip']))
        .default(['zstd', 'br', 'gzip']),
    })
    .default({}),
  securityHeaders: settings
    .nested({
      /** Add security headers to every response. */
      enabled: settings.boolean().default(true),
      /** Enables strict-transport-security with this max-age, such as 180d; 0 leaves it off. Only for HTTPS. */
      hsts: settings.duration().default(0),
      /** `x-frame-options`. */
      frameOptions: settings.oneOf(['DENY', 'SAMEORIGIN']).default('DENY'),
      /** `referrer-policy`. */
      referrerPolicy: settings
        .string(/^[\w-]+(,\s*[\w-]+)*$/, 'a referrer policy')
        .default('no-referrer'),
      /** `content-security-policy`. Off unless set. */
      contentSecurityPolicy: settings.string(/\S/, 'a content security policy'),
    })
    .default({}),
  /**
   * Rate limits by name. `global` limits every route; any other name
   * overrides the values of `rateLimit({ name })` in code.
   */
  rateLimits: settings
    .record(
      settings.nested({
        /** Requests allowed per window. */
        limit: settings.integer(1, 1_000_000_000),
        /** Window length; `global` defaults to `1m`. */
        window: settings.duration(),
        /** Who to count: `ip`, or `principal` (the authenticated principal, else the IP). Not for `global`, which runs before authentication. */
        by: settings.oneOf(['ip', 'principal']),
      }),
    )
    .default({}),
  loadShedding: settings
    .nested({
      /** Answer 503 with Retry-After while the process is overloaded. */
      enabled: settings.boolean().default(false),
      /** Shed while the mean event-loop delay over a sample is above this; 0 disables. */
      maxEventLoopDelay: settings.duration().default('500ms'),
      /** Shed while the V8 heap in use is above this; 0 disables. Defaults to 90% of the heap limit. */
      maxHeapUsed: settings.size(),
      /** Shed while resident memory is above this; 0 disables. */
      maxRss: settings.size().default(0),
      /** Sent as Retry-After, rounded up to whole seconds. */
      retryAfter: settings.duration().default('10s'),
      /** How often load is sampled. */
      sampleInterval: settings.duration().default('1s'),
      /** Report not ready while overloaded. */
      readiness: settings.boolean().default(true),
    })
    .default({}),
  cors: settings
    .nested({
      /** Allowed origins; CORS is off when empty. Exact, `https://*.example.com` or `*`. */
      origins: settings
        .list(
          settings.string(
            /^(\*|https?:\/\/\S+)$/,
            'an origin such as https://app.example.com, or *',
          ),
        )
        .default([]),
      /** Methods allowed in preflight responses. Defaults to the methods the path supports. */
      methods: settings.list(
        settings.string(/^[A-Z]+$/, 'an upper-case method'),
      ),
      /** Request headers allowed. Defaults to whatever the preflight asks for. */
      allowedHeaders: settings.list(
        settings.string(/^[\w-]+$/, 'a header name'),
      ),
      /** Response headers the browser may read, beyond the CORS-safelisted ones. */
      exposedHeaders: settings
        .list(settings.string(/^[\w-]+$/, 'a header name'))
        .default([]),
      /** Allow cookies and authorization headers. */
      credentials: settings.boolean().default(false),
      /**
       * Allow `*` together with `credentials`, echoing back every request's
       * origin: any website can then send requests with your users' cookies.
       * Refused at startup unless this is set.
       */
      allowAnyOriginWithCredentials: settings.boolean().default(false),
      /** How long browsers may cache preflight responses, such as 10m. */
      maxAge: settings.duration(),
    })
    .default({}),
  /** Answer 500, with the reason in the log, when what a handler returns doesn't fit its `response` schema. It takes time for each response, so it is for development, and on in `createTestApplication()`. */
  checkResponses: settings.boolean().default(false),
  errors: settings
    .nested({
      /** List non-`HttpError` causes in error responses. Development only. */
      exposeInternal: settings.boolean().default(false),
      /** Add the stack of the error behind each error response, and list internal causes. Development only. */
      stack: settings.boolean().default(false),
    })
    .default({}),
  websocket: settings
    .nested({
      /** Largest accepted message. */
      maxPayload: settings.size().default('64kb'),
      /** Bytes a socket may have waiting for a slow client; past it, `send()` drops messages and returns false. */
      maxBackpressure: settings.size().default('1mb'),
      /** Messages of one connection handled at the same time. Others wait their turn, and a connection with more than 4 MB of them waiting is closed with 1013. 1 handles them one by one. */
      maxRunning: settings.integer(1, 100_000).default(100),
      /** Close connections whose client stops answering pings; 0 disables. */
      idleTimeout: settings.duration().default('2m'),
      /**
       * Origins whose pages may open WebSockets, besides the server's own
       * host: exact, `https://*.example.com` or `*` for any. Defaults to
       * `cors.origins`. Requests without an `Origin` header (not from a
       * browser) are always let through.
       */
      origins: settings.list(
        settings.string(
          /^(\*|https?:\/\/\S+)$/,
          'an origin such as https://app.example.com, or *',
        ),
      ),
    })
    .default({}),
  docs: settings
    .nested({
      /** Serve Swagger UI and the OpenAPI document. Off by default; turn it on where the API should be browsable, such as in development. */
      enabled: settings.boolean().default(false),
      /** Where Swagger UI is served. */
      path: path.default('/docs'),
      /** `info.title` of the OpenAPI document. Defaults to the application's name. */
      title: settings.string(),
      /** `info.version` of the OpenAPI document. */
      version: settings.string().default('1.0.0'),
      /** `info.description` of the OpenAPI document. */
      description: settings.string(),
    })
    .default({}),
};

/** Settings under the `http` config section. */
export type HttpSettings = settings.Settings<typeof httpShape>;

/** The `http` config section. Overrides the settings passed to `provideHttp()`. */
export const HttpConfig = defineConfig('http', httpShape, {
  registeredBy: 'provideHttp()',
});
