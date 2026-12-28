import {
  type Injector,
  type Logger,
  type Span,
  withLogFields,
} from '@tessellation/core';
import { dropSpan } from '@tessellation/core/integration';

import type { ApiVersions } from './api-versions.js';
import type { CompiledRoute } from './compile.js';
import type { Compressor } from './compression.js';
import type { CorsPolicy } from './cors.js';
import type { ErrorMapper } from './error-mappers.js';
import {
  ErrorResponder,
  noRoute,
  websocketRequired,
} from './error-responder.js';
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
import type { RequestTracer } from './request-tracer.js';
import {
  type HttpRequest,
  requestState,
  type ResponseSink,
  sentHeader,
} from './request.js';
import { Responder } from './responder.js';
import { ResponseWriter } from './response-writer.js';
import { RouteRunner } from './route-runner.js';
import { RouteTable } from './route-table.js';
import type { RouteMatch } from './router.js';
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
  tracer?: RequestTracer | undefined;
  observe?: RequestObserver | undefined;
  errorMappers?: readonly ErrorMapper[];
  exposeInternalErrors?: boolean;
  checkResponses?: boolean;
  webSocketOrigins?: WebSocketOrigins | undefined;
  maxRunningMessages?: number;
  errorStacks?: boolean;
  versions?: ApiVersions | undefined;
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
  private readonly table: RouteTable;
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly cors: CorsPolicy | undefined;
  private readonly requestIdHeader: string | undefined;
  private readonly bodyLimit: number;
  private readonly trustProxy: number;
  private readonly tracer: RequestTracer | undefined;
  private readonly webSocketOrigins: WebSocketOrigins | undefined;
  private readonly maxRunningMessages: number;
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
    this.maxRunningMessages = options.maxRunningMessages ?? 100;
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
      checkResponses: options.checkResponses ?? false,
    });
    this.table = new RouteTable(routes, options.versions);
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
    return this.tracer === undefined
      ? this.process(request, sink, undefined)
      : this.tracer.run(request, (span) => this.process(request, sink, span));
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

    response = this.table.describe(request, response);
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
    const methods = this.table.methodsAt(request.path);
    const response =
      methods.length > 0
        ? cors.preflight(request, methods)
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
    const match = this.table.find(request);
    return match.kind === 'found'
      ? this.dispatch(exchange, match)
      : this.errors.reply(match.error, request, undefined);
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
      if (!route.traced) {
        dropSpan(span);
      }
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
    if (route.bodyLimit !== undefined) {
      requestState(exchange.request).bodyLimit = route.bodyLimit;
    }
    if (route.upload !== undefined) {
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
        maxRunning: this.maxRunningMessages,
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
