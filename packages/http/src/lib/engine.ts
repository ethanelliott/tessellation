import {
  type Injector,
  type Logger,
  type Span,
  type Tracer,
  withLogFields,
} from '@tessellation/core';
import { parseTraceparent } from '@tessellation/core/integration';

import type { CompiledRoute } from './compile.js';
import type { Compressor } from './compression.js';
import type { CorsPolicy } from './cors.js';
import type { ErrorMapper } from './error-mappers.js';
import {
  ErrorResponder,
  noRoute,
  websocketRequired,
} from './error-responder.js';
import { methodNotAllowed } from './errors.js';
import { InFlight } from './in-flight.js';
import { identifyProblem } from './problem-details.js';
import { Reply } from './reply.js';
import { requestId } from './request-id.js';
import { type RequestObserver, RequestRecorder } from './request-log.js';
import {
  type Delivery,
  releaseInjector,
  requestInjector,
  RequestScope,
  type RouteCall,
} from './request-scope.js';
import {
  type HttpRequest,
  requestState,
  type ResponseSink,
  sentHeader,
} from './request.js';
import { Responder } from './responder.js';
import { ResponseWriter } from './response-writer.js';
import { RouteRunner } from './route-runner.js';
import { type RouteMatch, Router } from './router.js';
import type { WebSocketOrigins } from './websocket-origins.js';
import { checkUpgrade } from './websocket-protocol.js';
import { UpgradeReply, WebSocketSession } from './websocket.js';

export interface EngineOptions {
  injector: Injector;
  logger: Logger;
  accessLog: boolean;
  cors?: CorsPolicy | undefined;
  requestIdHeader?: string | undefined;
  requestTimeout?: number;
  bodyLimit?: number;
  trustProxy?: number;
  securityHeaders?: readonly (readonly [string, string])[];
  compressor?: Compressor | undefined;
  etag?: boolean;
  tracer?: Tracer | undefined;
  observe?: RequestObserver | undefined;
  errorMappers?: readonly ErrorMapper[];
  exposeInternalErrors?: boolean;
  webSocketOrigins?: WebSocketOrigins | undefined;
  errorStacks?: boolean;
}

interface Exchange {
  readonly request: HttpRequest;
  readonly sink: ResponseSink;
  readonly span: Span | undefined;
  readonly started: number;
  route: CompiledRoute | undefined;
  requestInjector: Injector | undefined;
  scope: RequestScope | undefined;
  work: Promise<Reply> | undefined;
  protocol?: string;
}

type FoundRoute = Extract<RouteMatch<CompiledRoute>, { kind: 'found' }>;

export class HttpEngine {
  private readonly router = new Router<CompiledRoute>();
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly cors: CorsPolicy | undefined;
  private readonly requestIdHeader: string | undefined;
  private readonly bodyLimit: number;
  private readonly trustProxy: number;
  private readonly tracer: Tracer | undefined;
  private readonly webSocketOrigins: WebSocketOrigins | undefined;
  private readonly errors: ErrorResponder;
  private readonly writer: ResponseWriter;
  private readonly responder: Responder;
  private readonly runner: RouteRunner;
  private readonly recorder: RequestRecorder;
  private readonly inFlight = new InFlight();
  private readonly webSockets = new Set<WebSocketSession>();
  private readonly scopes = new Set<RequestScope>();
  private readonly sessionLifecycle = {
    opened: (session: WebSocketSession) => this.webSockets.add(session),
    closed: (session: WebSocketSession) => this.webSockets.delete(session),
  };

  constructor(
    readonly routes: readonly CompiledRoute[],
    options: EngineOptions,
  ) {
    const { logger } = options;
    this.injector = options.injector;
    this.logger = logger;
    this.recorder = new RequestRecorder(options);
    this.cors = options.cors?.enabled === true ? options.cors : undefined;
    this.requestIdHeader = options.requestIdHeader;
    this.bodyLimit = options.bodyLimit ?? 1024 * 1024;
    this.trustProxy = options.trustProxy ?? 0;
    this.tracer = options.tracer;
    this.webSocketOrigins = options.webSocketOrigins;
    this.errors = new ErrorResponder({ ...options, logger });
    this.writer = new ResponseWriter({
      logger,
      securityHeaders: options.securityHeaders ?? [],
      compressor: options.compressor,
      etag: options.etag ?? false,
    });
    this.responder = new Responder({
      logger,
      cors: this.cors,
      requestIdHeader: this.requestIdHeader,
      writer: this.writer,
    });
    this.runner = new RouteRunner({
      errors: this.errors,
      logger,
      requestTimeout: options.requestTimeout ?? 0,
      bodyLimit: this.bodyLimit,
    });
    for (const route of routes) {
      this.router.add(route.method, route.path, route);
    }
  }

  get closing(): boolean {
    return this.writer.closing;
  }

  set closing(value: boolean) {
    this.writer.closing = value;
  }

  get pending(): number {
    return this.inFlight.count;
  }

  get webSocketCount(): number {
    return this.webSockets.size;
  }

  get streamCount(): number {
    return this.writer.streamCount;
  }

  readonly handle = (request: HttpRequest, sink: ResponseSink): void => {
    this.inFlight.add();
    const state = requestState(request);
    state.trustedProxies = this.trustProxy;
    state.bodyLimit = this.bodyLimit;

    const failed = (error: unknown): void => {
      this.responder.lastResort(error, request, sink);
      this.inFlight.remove();
    };
    try {
      const work = this.identified(request, sink);
      if (work instanceof Promise) {
        work.then(this.inFlight.remove, failed);
        return;
      }
      this.inFlight.remove();
    } catch (error) {
      failed(error);
    }
  };

  private identified(
    request: HttpRequest,
    sink: ResponseSink,
  ): Promise<void> | undefined {
    if (this.requestIdHeader === undefined) {
      return this.traced(request, sink);
    }
    const id = requestId(sentHeader(request, this.requestIdHeader));
    requestState(request).id = id;
    return withLogFields({ requestId: id }, () => this.traced(request, sink));
  }

  closeWebSockets(code: number, reason: string): void {
    for (const session of [...this.webSockets]) {
      session.close(code, reason);
    }
  }

  abortRequests(reason: unknown): void {
    for (const scope of this.scopes) {
      scope.abort(reason);
    }
    this.writer.abortStreams(reason);
  }

  endStreams(reason: unknown): void {
    this.writer.endStreams(reason);
  }

  drain(): Promise<void> {
    return this.inFlight.drain();
  }

  private traced(
    request: HttpRequest,
    sink: ResponseSink,
  ): Promise<void> | undefined {
    if (this.tracer === undefined) {
      return this.process(request, sink, undefined);
    }
    return this.tracer.span(
      request.method,
      (span) => this.process(request, sink, span),
      {
        kind: 'server',
        parent: parseTraceparent(request.headers['traceparent']),
        attributes: {
          'http.request.method': request.method,
          'url.path': request.path,
        },
      },
    );
  }

  private process(
    request: HttpRequest,
    sink: ResponseSink,
    span: Span | undefined,
  ): Promise<void> | undefined {
    const exchange: Exchange = {
      request,
      sink,
      span,
      started: this.recorder.start(),
      route: undefined,
      requestInjector: undefined,
      scope: undefined,
      work: undefined,
    };
    if (this.cors?.isPreflight(request) === true) {
      return this.preflight(exchange, this.cors);
    }

    const response = this.respond(exchange);
    return response instanceof Promise
      ? response.then((reply) => this.finish(exchange, reply))
      : this.finish(exchange, response);
  }

  private finish(exchange: Exchange, reply: Reply): Promise<void> | undefined {
    const { request, span } = exchange;
    let response = reply;
    if (response instanceof UpgradeReply) {
      if (this.upgrade(exchange, response)) {
        this.responder.annotate(request, response, span);
        this.record(exchange, response);
        return undefined;
      }
      response = this.errors.reply(
        websocketRequired(),
        request,
        exchange.route,
      );
    }

    response = this.responder.annotate(request, response, span);
    const delivered = this.responder.deliver(this.delivery(exchange), response);
    if (delivered instanceof Reply) {
      this.finished(exchange, delivered);
      return undefined;
    }
    return delivered.then((sent) => {
      this.finished(exchange, sent);
    });
  }

  private finished(exchange: Exchange, sent: Reply): void {
    if (exchange.requestInjector !== undefined) {
      const pending = exchange.scope?.outlasting ?? exchange.work;
      releaseInjector(exchange.requestInjector, this.logger, pending);
    }
    this.record(exchange, sent);
  }

  private async preflight(exchange: Exchange, cors: CorsPolicy): Promise<void> {
    const { request } = exchange;
    const methods = this.router.find('\0', request.path);
    const response =
      methods.kind === 'method-not-allowed'
        ? cors.preflight(request, methods.allowed)
        : this.errors.reply(noRoute(request), request, undefined);
    identifyProblem(response, request, exchange.span?.traceId);
    const delivered = this.responder.deliver(this.delivery(exchange), response);
    const sent = delivered instanceof Reply ? delivered : await delivered;
    this.recorder.recordPreflight(request, {
      route: undefined,
      status: sent.status,
      started: exchange.started,
    });
  }

  private respond(exchange: Exchange): Reply | Promise<Reply> {
    const { request } = exchange;
    const match = this.router.find(request.method, request.path);
    if (match.kind === 'found') {
      return this.dispatch(exchange, match);
    }
    if (match.kind === 'method-not-allowed') {
      const allowed = match.allowed.join(', ');
      const error = methodNotAllowed(
        `${request.method} is not allowed on ${request.path}; use ${allowed}.`,
        { headers: { allow: allowed } },
      );
      return this.errors.reply(error, request, undefined);
    }
    return this.errors.reply(noRoute(request), request, undefined);
  }

  private dispatch(
    exchange: Exchange,
    { value: route, params }: FoundRoute,
  ): Reply | Promise<Reply> {
    const { request, span } = exchange;
    exchange.route = route;
    if (span !== undefined) {
      span.name = `${request.method} ${route.path}`;
      span.setAttribute('http.route', route.path);
    }
    try {
      if (route.websocket !== undefined) {
        exchange.protocol = checkUpgrade(request, route, this.webSocketOrigins);
      }
      const own = requestInjector(route, request, this.injector);
      exchange.requestInjector = own;
      const scope = this.openScope(exchange, route);
      const call: RouteCall = {
        route,
        request,
        injector: own ?? this.injector,
        scope,
        rawParams: params,
      };
      const work = this.runner.run(call);
      if (!(work instanceof Promise)) {
        this.scopes.delete(scope);
        return work;
      }
      exchange.work = work;
      return this.settle(work, call);
    } catch (error) {
      return this.errors.reply(error, request, route);
    }
  }

  private settle(work: Promise<Reply>, call: RouteCall): Promise<Reply> {
    const forget = (): void => {
      this.scopes.delete(call.scope);
    };
    work.then(forget, forget);
    return this.runner.withTimeout(work, call);
  }

  private openScope(exchange: Exchange, route: CompiledRoute): RequestScope {
    const scope = new RequestScope(exchange.sink);
    exchange.scope = scope;
    this.scopes.add(scope);
    if (route.upload !== undefined) {
      requestState(exchange.request).bodyLimit =
        route.upload.limit ?? this.bodyLimit;
      scope.upload = exchange.request.stream();
    }
    return scope;
  }

  private upgrade(exchange: Exchange, reply: UpgradeReply): boolean {
    const { route, sink, request, requestInjector } = exchange;
    if (route?.websocket === undefined || sink.upgrade === undefined) {
      return false;
    }
    sink.upgrade(
      new WebSocketSession({
        route: route.path,
        handlers: route.websocket,
        protocol: exchange.protocol ?? '',
        reply,
        injector: requestInjector ?? this.injector,
        logger: this.logger,
        lifecycle: this.sessionLifecycle,
        release:
          requestInjector === undefined
            ? undefined
            : () => {
                releaseInjector(requestInjector, this.logger);
              },
      }),
    );
    requestState(request).responded = true;
    return true;
  }

  private delivery(exchange: Exchange): Delivery {
    return {
      request: exchange.request,
      sink: exchange.sink,
      route: exchange.route,
      injector: exchange.requestInjector ?? this.injector,
      scope: exchange.scope,
    };
  }

  private record(exchange: Exchange, response: Reply): void {
    this.recorder.record(exchange.request, {
      route: exchange.route?.path,
      status: response.status,
      started: exchange.started,
      logged: exchange.route?.logged,
    });
  }
}
