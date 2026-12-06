import {
  inject,
  METRICS,
  InjectionToken,
  Injector,
  Logger,
  onShutdown,
  onStart,
  provide,
  provideConfig,
  Tracer,
  type ProvidedIn,
  type Provider,
} from '@tessellation/core';

import { AUTH_STRATEGIES } from './auth/strategy.js';
import { compileRoutes } from './compile.js';
import { Compressor } from './compression.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { CorsPolicy } from './cors.js';
import { docsRoutes } from './docs.js';
import { HTTP_ERROR_MAPPERS } from './errors.js';
import { HttpEngine } from './engine.js';
import { rateLimit } from './rate-limit.js';
import type { Middleware, RouteTree } from './routes.js';
import { securityHeaders } from './security-headers.js';
import { nodeTransport } from './transports/node.js';
import {
  dispatch,
  type TestRequestInit,
  type TestResponse,
} from './testing.js';
import type { ListeningServer, Transport } from './transports/transport.js';

type NestedSettings =
  | 'websocket'
  | 'docs'
  | 'cors'
  | 'requestId'
  | 'compression'
  | 'securityHeaders'
  | 'rateLimit'
  | 'errors';
const NESTED: readonly NestedSettings[] = [
  'errors',
  'websocket',
  'docs',
  'cors',
  'requestId',
  'compression',
  'securityHeaders',
  'rateLimit',
];

export interface HttpOptions extends Omit<HttpSettings, NestedSettings> {
  /** Route trees to serve. */
  routes: readonly RouteTree[];
  /** Path prefix for every route, such as `/api`. */
  prefix?: string;
  /** Middleware for every route, outermost first. */
  middleware?: readonly Middleware[];
  docs?: HttpSettings['docs'];
  /** Cross-origin resource sharing; off unless origins are given. */
  cors?: HttpSettings['cors'];
  requestId?: HttpSettings['requestId'];
  compression?: HttpSettings['compression'];
  securityHeaders?: HttpSettings['securityHeaders'];
  /** A rate limit for every route; off unless `limit` is given. */
  rateLimit?: HttpSettings['rateLimit'];
  websocket?: HttpSettings['websocket'];
  /** How errors are reported to clients. */
  errors?: HttpSettings['errors'];
}

/**
 * Global middleware contributed by other modules, outermost first. Runs
 * before the middleware passed to `provideHttp()`.
 */
export const HTTP_MIDDLEWARE = new InjectionToken<Middleware[]>(
  'HTTP_MIDDLEWARE',
);

/** Adds global middleware from a module, such as metrics or auditing. */
export function provideHttpMiddleware(...middleware: Middleware[]): Provider[] {
  return middleware.map((entry) =>
    provide(HTTP_MIDDLEWARE, { useValue: entry, multi: true }),
  );
}

export const HTTP_OPTIONS = new InjectionToken<HttpOptions>('HTTP_OPTIONS');

const DEFAULT_BODY_LIMIT = 1024 * 1024;
/** How long aborted requests get to answer before connections are closed. */
const ABORT_GRACE = 1000;

/** Whether `promise` settles within `ms`. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The HTTP server. Starts listening in a start hook; on shutdown it stops
 * accepting connections, lets in-flight requests finish (asking clients to
 * close their connections), then closes what is left.
 */
export class HttpServer implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  /** Code options with the `http` config section applied on top. */
  readonly options: HttpOptions;
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('http');
  private readonly plugins = inject(HTTP_MIDDLEWARE, { optional: true }) ?? [];
  private readonly metrics = inject(METRICS, { optional: true });
  private readonly tracer = inject(Tracer);
  private readonly errorMappers =
    inject(HTTP_ERROR_MAPPERS, { optional: true }) ?? [];
  private readonly authStrategies =
    inject(AUTH_STRATEGIES, { optional: true }) ?? [];
  private engine: HttpEngine | undefined;
  private server: ListeningServer | undefined;
  private transportName: string | undefined;

  constructor() {
    const code = inject(HTTP_OPTIONS);
    const config = inject(HttpConfig, { optional: true }) ?? {};
    const merged: Record<string, unknown> = { ...code, ...config };
    for (const key of NESTED) {
      merged[key] = { ...code[key], ...config[key] };
    }
    this.options = merged as unknown as HttpOptions;
  }

  /** The bound port, once listening. */
  get port(): number | undefined {
    return this.server?.port;
  }

  /** The transport in use, once listening: `uws` or `node`. */
  get transport(): string | undefined {
    return this.transportName;
  }

  async listen(): Promise<void> {
    if (this.engine !== undefined) {
      return;
    }

    const { options } = this;
    const routes = compileRoutes(options.routes, {
      prefix: options.prefix,
      middleware: this.globalMiddleware(),
    });
    const docs = options.docs ?? {};
    const docsPath = docs.path ?? '/docs';
    const docsEnabled = docs.enabled ?? true;
    if (docsEnabled) {
      routes.push(
        ...docsRoutes(routes, {
          path: docsPath,
          securitySchemes: Object.fromEntries(
            this.authStrategies
              .filter((strategy) => strategy.scheme !== undefined)
              .map((strategy) => [strategy.name, strategy.scheme]),
          ),
          title: docs.title ?? 'API',
          version: docs.version ?? '1.0.0',
          ...(docs.description === undefined
            ? {}
            : { description: docs.description }),
        }),
      );
    }
    const cors = new CorsPolicy(options.cors ?? {});
    if (cors.allowsAnyOriginWithCredentials) {
      this.log.warn(
        "CORS allows any origin with credentials: any website can send requests with your users' cookies. List the allowed origins instead.",
      );
    }
    this.engine = new HttpEngine(routes, {
      injector: this.injector,
      logger: this.log,
      accessLog: options.accessLog ?? false,
      cors,
      requestIdHeader:
        options.requestId?.enabled === false
          ? undefined
          : (options.requestId?.header ?? 'x-request-id').toLowerCase(),
      requestTimeout: options.requestTimeout ?? 0,
      bodyLimit: options.bodyLimit ?? DEFAULT_BODY_LIMIT,
      trustProxy: options.trustProxy ?? 0,
      securityHeaders:
        options.securityHeaders?.enabled === false
          ? []
          : securityHeaders(options.securityHeaders),
      compressor:
        options.compression?.enabled === true
          ? new Compressor(options.compression)
          : undefined,
      observe: this.requestMetrics(),
      etag: options.etag ?? false,
      tracer: this.tracer.enabled ? this.tracer : undefined,
      errorMappers: this.errorMappers,
      exposeInternalErrors: options.errors?.exposeInternal ?? false,
    });
    if (options.errors?.exposeInternal === true) {
      this.log.warn(
        'Error responses list internal causes (http.errors.exposeInternal); do not enable this in production.',
      );
    }

    if (options.transport === 'none') {
      this.transportName = 'none';
      this.log.info('HTTP server ready without a transport', {
        routes: routes.length,
      });
      return;
    }

    const transport = await this.selectTransport();
    this.transportName = transport.name;
    this.server = await transport.listen(
      {
        port: options.port ?? 8080,
        host: options.host,
        bodyLimit: options.bodyLimit ?? DEFAULT_BODY_LIMIT,
        keepAliveTimeout: options.keepAliveTimeout ?? 65_000,
        headersTimeout: options.headersTimeout ?? 66_000,
        receiveTimeout: options.receiveTimeout ?? 300_000,
        websocket: {
          maxPayload: options.websocket?.maxPayload ?? 64 * 1024,
          idleTimeout: options.websocket?.idleTimeout ?? 120_000,
        },
      },
      this.engine.handle,
    );

    this.log.info('HTTP server listening', {
      port: this.server.port,
      transport: transport.name,
      routes: routes.length,
      docs: docsEnabled ? docsPath : false,
    });
  }

  /** Request metrics, when `provideMetrics()` is used. */
  private requestMetrics():
    | ((method: string, route: string, status: number, seconds: number) => void)
    | undefined {
    const { metrics } = this;
    if (metrics === null) {
      return undefined;
    }
    const duration = metrics.histogram(
      'http_request_duration_seconds',
      'HTTP request duration in seconds, by method, route pattern and status.',
      { labels: ['method', 'route', 'status'] },
    );
    metrics.gauge('http_requests_in_flight', 'HTTP requests being handled.', {
      collect: (gauge) => gauge.set(this.engine?.pending ?? 0),
    });
    metrics.gauge('websocket_connections', 'Open WebSocket connections.', {
      collect: (gauge) => gauge.set(this.engine?.webSocketCount ?? 0),
    });
    return (method, route, status, seconds) =>
      duration.observe(seconds, { method, route, status });
  }

  /** The rate limit from config, then plugin middleware, then `provideHttp({ middleware })`. */
  private globalMiddleware(): Middleware[] {
    const { rateLimit: limits, middleware = [] } = this.options;
    const global: Middleware[] = [];

    if (limits?.limit !== undefined) {
      const header = limits.keyHeader?.toLowerCase();
      global.push(
        rateLimit({
          limit: limits.limit,
          window: limits.window ?? 60_000,
          name: 'global',
          // Requests without the header are counted by client IP, so leaving
          // it out cannot skip the limit.
          ...(header === undefined
            ? {}
            : {
                key: (context) => {
                  const value = context.request.headers[header];
                  return value === undefined || value === ''
                    ? `ip:${context.request.clientIp}`
                    : `key:${value}`;
                },
              }),
        }),
      );
    }

    global.push(...this.plugins, ...middleware);
    return global;
  }

  /**
   * Sends a request through the full pipeline in memory, without a socket.
   * Use it in tests, with `http.transport: none` to skip listening.
   *
   * ```ts
   * const response = await server.request({ method: 'POST', path: '/users', body: { name: 'Ada' } });
   * expect(response.status).toBe(201);
   * ```
   */
  request(init: TestRequestInit): Promise<TestResponse> {
    if (this.engine === undefined) {
      throw new Error('The HTTP server has not started.');
    }
    return dispatch(this.engine, init);
  }

  /** Sends a message to every WebSocket subscribed to `topic`, on any route. */
  publish(topic: string, message: string | Uint8Array): void {
    this.server?.publish(topic, message);
  }

  /** Graceful close: stop accepting, drain in-flight requests, close connections. */
  async close(): Promise<void> {
    const { server, engine } = this;
    if (server === undefined || engine === undefined) {
      return;
    }

    engine.closing = true;
    server.stopAccepting();
    engine.closeWebSockets(1001, 'The server is shutting down.');
    // Event streams never finish on their own; their clients reconnect.
    engine.endStreams(
      new DOMException('The server is shutting down.', 'AbortError'),
    );
    if (engine.pending > 0) {
      const drainTimeout = this.options.drainTimeout ?? 5000;
      this.log.info('Waiting for in-flight requests', {
        pending: engine.pending,
        timeoutMs: drainTimeout,
      });
      if (!(await within(engine.drain(), drainTimeout))) {
        // Ask what is still running to stop, and give it a moment to answer.
        this.log.warn('In-flight requests did not finish; aborting them', {
          pending: engine.pending,
        });
        engine.abortRequests(
          new DOMException('The server is shutting down.', 'AbortError'),
        );
        await within(engine.drain(), ABORT_GRACE);
      }
    }
    await this.forceClose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.forceClose();
  }

  private async forceClose(): Promise<void> {
    const { server } = this;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    await server.close();
  }

  private async selectTransport(): Promise<Transport> {
    const choice = this.options.transport ?? 'auto';
    if (choice === 'node') {
      return nodeTransport;
    }

    try {
      const { uwsTransport } = await import('./transports/uws.js');
      return await uwsTransport();
    } catch (error) {
      if (choice === 'uws') {
        throw new Error('The uws transport could not be loaded.', {
          cause: error,
        });
      }
      this.log.warn('uWebSockets.js is unavailable; using node:http', {
        err: error,
      });
      return nodeTransport;
    }
  }
}

/**
 * Serves routes over HTTP for the lifetime of the application.
 *
 * ```ts
 * provideHttp({ prefix: '/api', routes: [userRoutes] })
 * ```
 */
export function provideHttp(options: HttpOptions): Provider[] {
  return [
    provide(HTTP_OPTIONS, { useValue: options }),
    provideConfig(HttpConfig),
    HttpServer,
    onStart(() => inject(HttpServer).listen()),
    onShutdown(() => inject(HttpServer).close()),
  ];
}
