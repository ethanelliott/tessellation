import {
  type ConfigValues,
  inject,
  InjectionToken,
  Injector,
  Logger,
  MetricsRegistry,
  onStart,
  provide,
  provideConfig,
  type Provider,
  readinessCheck,
  Tracer,
} from '@tessellation/core';
import { provideTestConfig } from '@tessellation/core/integration';

import { API_VERSIONS } from './api-versions.js';
import { AUTH_STRATEGIES } from './auth/strategy.js';
import { type CompiledRoute, compileRoutes } from './compile.js';
import { Compressor } from './compression.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { CorsPolicy } from './cors.js';
import { docsRoutes } from './docs.js';
import { type EngineOptions, HttpEngine } from './engine.js';
import { HTTP_ERROR_MAPPERS } from './error-mappers.js';
import {
  describeOverload,
  type LoadShedding,
  loadShedding,
} from './load-shedding.js';
import { checkRateLimits, globalRateLimit } from './rate-limit.js';
import type { Middleware, RouteTree } from './routes.js';
import { securityHeaders } from './security-headers.js';
import { securitySummary } from './security-summary.js';
import {
  dispatch,
  type TestRequestInit,
  type TestResponse,
} from './testing.js';
import {
  certificateFiles,
  readCertificate,
  watchCertificate,
} from './transports/certificate.js';
import { nodeTransport } from './transports/node.js';
import type {
  ListeningServer,
  Transport,
  TransportOptions,
  TransportTls,
} from './transports/transport.js';
import { RouteUrls } from './urls.js';
import { WebSocketOrigins } from './websocket-origins.js';

export interface HttpOptions extends ConfigValues<typeof HttpConfig> {
  /** Path prefix for every route, such as `/api`. */
  prefix?: string;
}

interface HttpApp {
  readonly prefix: string | undefined;
}

const HTTP_ROUTES = new InjectionToken<RouteTree[]>('HTTP_ROUTES');

/**
 * Adds route trees to the HTTP server, from whichever module provides them.
 * Routes are matched in provider order.
 *
 * @example
 * ```ts
 * export function provideProjects(): Provider[] {
 *   return [provideRoutes(projectRoutes, taskRoutes), ProjectStore];
 * }
 * ```
 */
export function provideRoutes(...trees: RouteTree[]): Provider[] {
  return trees.map((tree) =>
    provide(HTTP_ROUTES, { useValue: tree, multi: true }),
  );
}

const HTTP_MIDDLEWARE = new InjectionToken<Middleware[]>('HTTP_MIDDLEWARE');

/**
 * Adds middleware that runs for every route. Middleware runs in provider
 * order, outermost first, from whichever module provides it.
 *
 * @example
 * ```ts
 * providers: [provideHttpMiddleware(serverTiming), provideHttp()]
 * ```
 */
export function provideHttpMiddleware(...middleware: Middleware[]): Provider[] {
  return middleware.map((entry) =>
    provide(HTTP_MIDDLEWARE, { useValue: entry, multi: true }),
  );
}

const HTTP_APP = new InjectionToken<HttpApp>('HTTP_APP');

const ABORT_GRACE = 1000;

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

/** The HTTP server. Listens on start and drains gracefully on shutdown. */
export class HttpServer implements AsyncDisposable {
  /** The `http` config section, over the settings given to `provideHttp()`. */
  readonly settings: HttpSettings = inject(HttpConfig);
  private readonly app = inject(HTTP_APP);
  private readonly routes = inject(HTTP_ROUTES, { optional: true }) ?? [];
  private readonly urls = inject(RouteUrls);
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('http');
  private readonly middleware =
    inject(HTTP_MIDDLEWARE, { optional: true }) ?? [];
  private readonly metrics = inject(MetricsRegistry);
  private readonly tracer = inject(Tracer);
  private readonly errorMappers =
    inject(HTTP_ERROR_MAPPERS, { optional: true }) ?? [];
  private readonly authStrategies =
    inject(AUTH_STRATEGIES, { optional: true }) ?? [];
  private readonly versions =
    inject(API_VERSIONS, { optional: true }) ?? undefined;
  private engine: HttpEngine | undefined;
  private shedding: LoadShedding | undefined;
  private server: ListeningServer | undefined;
  private transportName: string | undefined;
  private stopWatching: (() => void) | undefined;

  /** The bound port, once listening. */
  get port(): number | undefined {
    return this.server?.port;
  }

  /** The transport in use, once listening: `uws`, `node` or `none`. */
  get transport(): string | undefined {
    return this.transportName;
  }

  async listen(): Promise<void> {
    if (this.engine !== undefined) {
      return;
    }

    const { settings } = this;
    this.shedding = loadShedding(settings.loadShedding, {
      logger: this.log,
      metrics: this.metrics,
    });
    const routes = this.compile();
    this.urls.register(routes);
    const engine = this.createEngine(routes);
    this.engine = engine;
    this.shedding?.monitor.start();
    this.log.info(
      'HTTP security settings',
      securitySummary(
        settings,
        this.authStrategies.map((strategy) => strategy.name),
      ),
    );

    if (settings.transport === 'none') {
      this.transportName = 'none';
      this.log.info('HTTP server ready without a transport', {
        routes: routes.length,
      });
      return;
    }

    const transport = await this.selectTransport();
    this.transportName = transport.name;
    const tls = await this.loadTls();
    this.server = await transport.listen(
      this.transportOptions(tls),
      engine.handle,
    );
    this.watchCertificate(tls, this.server);

    const { docs } = settings;
    this.log.info('HTTP server listening', {
      port: this.server.port,
      transport: transport.name,
      tls: tls !== undefined,
      routes: routes.length,
      docs: docs.enabled ? docs.path : false,
    });
  }

  private compile(): CompiledRoute[] {
    const routes = compileRoutes(this.routes, {
      prefix: this.app.prefix,
      middleware: this.globalMiddleware(),
    });
    const { docs } = this.settings;
    if (docs.enabled) {
      routes.push(
        ...docsRoutes(routes, {
          path: docs.path,
          securitySchemes: Object.fromEntries(
            this.authStrategies
              .filter((strategy) => strategy.scheme !== undefined)
              .map((strategy) => [strategy.name, strategy.scheme]),
          ),
          title: docs.title,
          version: docs.version,
          versions: this.versions,
          ...(docs.description === undefined
            ? {}
            : { description: docs.description }),
        }),
      );
    }
    return routes;
  }

  private createEngine(routes: readonly CompiledRoute[]): HttpEngine {
    const { settings } = this;
    const cors = new CorsPolicy(settings.cors);
    if (cors.allowsAnyOriginWithCredentials) {
      this.log.warn(
        "CORS allows any origin with credentials: any website can send requests with your users' cookies. List the allowed origins instead.",
      );
    }
    if (settings.errors.exposeInternal) {
      this.log.warn(
        'Error responses list internal causes (http.errors.exposeInternal); do not enable this in production.',
      );
    }
    if (settings.errors.stack) {
      this.log.warn(
        'Error responses include stack traces (http.errors.stack); do not enable this in production.',
      );
    }
    return new HttpEngine(routes, {
      injector: this.injector,
      logger: this.log,
      accessLog: settings.accessLog,
      cors,
      requestIdHeader: settings.requestId.enabled
        ? settings.requestId.header.toLowerCase()
        : undefined,
      requestTimeout: settings.requestTimeout,
      bodyLimit: settings.bodyLimit,
      trustProxy: settings.trustProxy,
      securityHeaders: settings.securityHeaders.enabled
        ? securityHeaders(settings.securityHeaders)
        : [],
      compressor: settings.compression.enabled
        ? new Compressor(settings.compression)
        : undefined,
      observe: this.requestMetrics(),
      etag: settings.etag,
      tracer: this.tracer.enabled ? this.tracer : undefined,
      errorMappers: this.errorMappers,
      exposeInternalErrors: settings.errors.exposeInternal,
      webSocketOrigins: new WebSocketOrigins(
        settings.websocket.origins ?? settings.cors.origins,
        settings.trustProxy,
      ),
      errorStacks: settings.errors.stack,
      versions: this.versions,
    });
  }

  private async loadTls(): Promise<TransportTls | undefined> {
    const { tls } = this.settings;
    const files = certificateFiles(tls);
    return files === undefined
      ? undefined
      : {
          files,
          certificate: await readCertificate(files),
          http2: tls?.http2 === true,
        };
  }

  private watchCertificate(
    tls: TransportTls | undefined,
    { replaceCertificate }: ListeningServer,
  ): void {
    if (tls !== undefined && replaceCertificate !== undefined) {
      this.stopWatching = watchCertificate({
        files: tls.files,
        current: tls.certificate,
        log: this.log,
        replace: replaceCertificate,
      });
    }
  }

  private transportOptions(tls: TransportTls | undefined): TransportOptions {
    const { settings } = this;
    return {
      port: settings.port,
      host: settings.host,
      tls,
      keepAliveTimeout: settings.keepAliveTimeout,
      headersTimeout: settings.headersTimeout,
      receiveTimeout: settings.receiveTimeout,
      websocket: settings.websocket,
    };
  }

  private requestMetrics(): EngineOptions['observe'] {
    const { metrics } = this;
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
    return ({ method, route, status, seconds }) => {
      duration.observe(seconds, { method, route, status });
    };
  }

  private globalMiddleware(): Middleware[] {
    const limits = this.settings.rateLimits;
    checkRateLimits(limits);
    const global: Middleware[] = [];
    if (this.shedding !== undefined) {
      global.push(this.shedding.middleware);
    }
    const limited = globalRateLimit(limits['global']);
    if (limited !== undefined) {
      global.push(limited);
    }
    global.push(...this.middleware);
    return global;
  }

  /** Throws while load shedding is on, reported to readiness, and the server is overloaded. */
  checkLoad(): void {
    const overload =
      this.shedding?.readiness === true
        ? this.shedding.monitor.current
        : undefined;
    if (overload !== undefined) {
      throw new Error(`Overloaded: ${describeOverload(overload)}.`);
    }
  }

  /** Sends a request through the full pipeline in memory, without a socket. */
  request(init: TestRequestInit): Promise<TestResponse> {
    if (this.engine === undefined) {
      throw new Error('The HTTP server has not started.');
    }
    return dispatch(this.engine, init);
  }

  /** Stops accepting, drains in-flight requests, then closes connections. */
  async close(): Promise<void> {
    const { server, engine } = this;
    if (server === undefined || engine === undefined) {
      return;
    }

    engine.closing = true;
    server.stopAccepting();
    engine.closeWebSockets(1001, 'The server is shutting down.');
    engine.endStreams(
      new DOMException('The server is shutting down.', 'AbortError'),
    );
    if (engine.pending > 0) {
      const { drainTimeout } = this.settings;
      this.log.info('Waiting for in-flight requests', {
        pending: engine.pending,
        timeoutMs: drainTimeout,
      });
      if (!(await within(engine.drain(), drainTimeout))) {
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
    this.shedding?.monitor.stop();
    this.stopWatching?.();
    const { server } = this;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    await server.close();
  }

  private async selectTransport(): Promise<Transport> {
    const choice = this.settings.transport;
    if (
      choice === 'node' ||
      (choice === 'auto' && this.settings.tls !== undefined)
    ) {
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
 * Serves the routes from {@link provideRoutes} over HTTP for the lifetime of
 * the application. Settings other than `prefix` are defaults that the `http`
 * config section overrides. In `createTestApplication()` the transport
 * defaults to `none`. Add global middleware with
 * {@link provideHttpMiddleware}.
 *
 * ```ts
 * providers: [provideRoutes(userRoutes), provideHttp({ prefix: '/api', port: 3000 })]
 * ```
 */
export function provideHttp(options: HttpOptions = {}): Provider[] {
  const { prefix, ...settings } = options;
  return [
    provide(HTTP_APP, { useValue: { prefix } }),
    provideConfig(HttpConfig, settings),
    provideTestConfig(HttpConfig, { transport: 'none' }),
    HttpServer,
    readinessCheck('http-load', () => {
      inject(HttpServer).checkLoad();
    }),
    onStart(async () => {
      const server = inject(HttpServer);
      await server.listen();
      return () => server.close();
    }),
  ];
}
