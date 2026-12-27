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
  provideDoctorCheck,
  type Provider,
  readinessCheck,
} from '@tessellation/core';
import {
  COMMAND_MODE,
  provideTestConfig,
} from '@tessellation/core/integration';

import { API_VERSIONS } from './api-versions.js';
import { AUTH_STRATEGIES } from './auth/strategy.js';
import { type CompiledRoute, compileRoutes } from './compile.js';
import { Compressor } from './compression.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { CorsPolicy } from './cors.js';
import { type ApiOptions, describeApi, docsRoutes } from './docs.js';
import { changesDataOpenly, routesCheck, settingsCheck } from './doctor.js';
import { type EngineOptions, HttpEngine } from './engine.js';
import { HTTP_ERROR_MAPPERS } from './error-mappers.js';
import {
  describeOverload,
  type LoadShedding,
  loadShedding,
} from './load-shedding.js';
import { openApiCommand } from './openapi-command.js';
import { checkRateLimits, globalRateLimit } from './rate-limit.js';
import { RequestTracer } from './request-tracer.js';
import { RouteTools } from './route-tools.js';
import type { Middleware, RouteTree } from './routes.js';
import { securityHeaders } from './security-headers.js';
import { securitySummary } from './security-summary.js';
import { SEPARATE_ROUTES } from './separate-routes.js';
import { warnAboutSettings } from './settings-warnings.js';
import {
  dispatch,
  type TestRequestInit,
  type TestResponse,
} from './testing.js';
import { watchCertificate } from './transports/certificate.js';
import {
  loadTls,
  selectTransport,
  transportOptions,
} from './transports/select-transport.js';
import type { ListeningServer, TransportTls } from './transports/transport.js';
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
  private readonly separate = (
    inject(SEPARATE_ROUTES, { optional: true }) ?? []
  ).filter((routes) => routes !== undefined);
  private readonly urls = inject(RouteUrls);
  private readonly tools = inject(RouteTools);
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('http');
  private readonly middleware =
    inject(HTTP_MIDDLEWARE, { optional: true }) ?? [];
  private readonly metrics = inject(MetricsRegistry);
  private readonly tracer = new RequestTracer();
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
  private readonly commandMode = inject(COMMAND_MODE);
  private stopWatching: (() => void) | undefined;

  /** The bound port, once listening. */
  get port(): number | undefined {
    return this.server?.port;
  }

  /** The transport in use, once listening: `uws`, `node`, `bun` or `none`. */
  get transport(): string | undefined {
    return this.transportName;
  }

  async listen(): Promise<void> {
    if (this.engine !== undefined) {
      return;
    }

    const { settings } = this;
    if (this.commandMode) {
      this.urls.register(this.compile());
      return;
    }
    this.shedding = this.createShedding();
    const routes = this.compile();
    this.urls.register(routes);
    const engine = this.createEngine(routes);
    this.engine = engine;
    this.tools.register(
      routes,
      (init, options) => this.request(init, options),
      this.versions,
    );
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
    await this.bind(engine, routes.length);
  }

  private async bind(engine: HttpEngine, routes: number): Promise<void> {
    const { settings } = this;
    const transport = await selectTransport(settings, this.log);
    this.transportName = transport.name;
    const tls = await loadTls(settings.tls);
    this.server = await transport.listen(
      transportOptions(settings, tls),
      engine.handle,
    );
    this.watchCertificate(tls, this.server);

    const { docs } = settings;
    this.log.info('HTTP server listening', {
      port: this.server.port,
      transport: transport.name,
      tls: tls !== undefined,
      routes,
      docs: docs.enabled ? docs.path : false,
      ...Object.fromEntries(
        this.separate.map(({ name, path }) => [name, path]),
      ),
    });
  }

  private compileRoutes(): CompiledRoute[] {
    return compileRoutes(this.routes, {
      prefix: this.app.prefix,
      middleware: this.globalMiddleware(),
    });
  }

  private compile(): CompiledRoute[] {
    const routes = this.compileRoutes();
    const { docs } = this.settings;
    if (docs.enabled) {
      routes.push(
        ...docsRoutes(routes, {
          path: docs.path,
          ...this.apiOptions(),
        }),
      );
    }
    for (const { tree, globalMiddleware = false } of this.separate) {
      const middleware = globalMiddleware ? this.globalMiddleware() : [];
      routes.push(...compileRoutes([tree], { middleware }));
    }
    return routes;
  }

  /**
   * The routes that change data without middleware that asks who is calling,
   * such as `POST /notes`. The server need not be listening.
   */
  openRoutes(): string[] {
    return this.compileRoutes()
      .filter((route) => changesDataOpenly(route))
      .map(({ method, path }) => `${method} ${path}`);
  }

  /**
   * The OpenAPI document of the routes. With `provideApiVersions()` it is the
   * one of `version`, or else of the newest. The server need not be listening.
   */
  openApi(version?: string): Readonly<Record<string, unknown>> {
    this.shedding ??= this.createShedding();
    const routes = this.compileRoutes();
    return { ...describeApi(routes, this.apiOptions(), version) };
  }

  private createShedding(): LoadShedding | undefined {
    return loadShedding(this.settings.loadShedding, {
      logger: this.log,
      metrics: this.metrics,
    });
  }

  private apiOptions(): ApiOptions {
    const { title, version, description } = this.settings.docs;
    return {
      title,
      version,
      versions: this.versions,
      securitySchemes: this.securitySchemes(),
      optInSchemes: new Set(
        this.authStrategies
          .filter(({ optIn }) => optIn === true)
          .map(({ name }) => name),
      ),
      ...(description === undefined ? {} : { description }),
    };
  }

  private securitySchemes(): Record<string, unknown> {
    return Object.fromEntries(
      this.authStrategies
        .filter((strategy) => strategy.scheme !== undefined)
        .map((strategy) => [strategy.name, strategy.scheme]),
    );
  }

  private createEngine(routes: readonly CompiledRoute[]): HttpEngine {
    const { settings } = this;
    const cors = new CorsPolicy(settings.cors);
    warnAboutSettings(settings, cors, this.log);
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
      tracer: this.tracer,
      errorMappers: this.errorMappers,
      exposeInternalErrors: settings.errors.exposeInternal,
      webSocketOrigins: new WebSocketOrigins(
        settings.websocket.origins ?? settings.cors.origins,
        settings.trustProxy,
      ),
      maxRunningMessages: settings.websocket.maxRunning,
      errorStacks: settings.errors.stack,
      versions: this.versions,
    });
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

  private requestMetrics(): EngineOptions['observe'] {
    const { metrics } = this;
    const duration = metrics.histogram(
      'http_request_duration_seconds',
      'HTTP request duration in seconds, by method, route pattern and status.',
      { labels: ['method', 'route', 'status'], unit: 's' },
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

  /**
   * Sends a request through the full pipeline in memory, without a socket.
   * Aborting `signal` is like the client disconnecting, and rejects.
   */
  request(
    init: TestRequestInit,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<TestResponse> {
    if (this.engine === undefined) {
      throw new Error('The HTTP server has not started.');
    }
    return dispatch(this.engine, init, signal);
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
    provideDoctorCheck(settingsCheck),
    provideDoctorCheck(routesCheck(() => inject(HttpServer).openRoutes())),
    openApiCommand((version) => inject(HttpServer).openApi(version)),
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
