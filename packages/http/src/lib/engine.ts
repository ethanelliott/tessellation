import { randomUUID } from 'node:crypto';

import {
  Injector,
  type Logger,
  parseTraceparent,
  provide,
  runInInjectionContext,
  type Span,
  type StandardSchemaIssue,
  type StandardSchemaV1,
  type Tracer,
  withLogFields,
} from '@tessellation/core';

import type { CompiledRoute, ParamLevel } from './compile.js';
import type { Compressor } from './compression.js';
import type { CorsPolicy } from './cors.js';
import {
  badRequest,
  type ErrorMapper,
  errorReply,
  HttpError,
  identifyProblem,
  internalError,
  isProblem,
  methodNotAllowed,
  notFound,
  serviceUnavailable,
  toHttpError,
} from './errors.js';
import { etagMatches, weakEtag } from './etag.js';
import { Reply } from './reply.js';
import {
  HttpRequest,
  type ResponseSink,
  type ResponseStream,
} from './request.js';
import { type StreamChunk, StreamBody } from './streaming.js';
import { Upload, type UploadBody } from './upload.js';
import { UpgradeReply, WebSocketSession } from './websocket.js';
import { Router } from './router.js';
import type { BodyType, RawQuery } from './routes.js';

type Schema = StandardSchemaV1;

export interface EngineOptions {
  /** The application injector; request injectors are its children. */
  injector: Injector;
  logger: Logger;
  accessLog: boolean;
  /** Applied to every response, and answers preflight requests. */
  cors?: CorsPolicy | undefined;
  /** Header carrying request ids, lower-case; undefined disables request ids. */
  requestIdHeader?: string | undefined;
  /** Milliseconds before a request is answered with 503; 0 disables. */
  requestTimeout?: number;
  /** The default limit for streamed bodies (`upload()`), in bytes. */
  bodyLimit?: number;
  /** Proxies in front of the server, for `HttpRequest.clientIp`. */
  trustProxy?: number;
  /** Added to every response that does not set them. */
  securityHeaders?: readonly (readonly [string, string])[];
  /** Compresses responses the client accepts compressed. */
  compressor?: Compressor | undefined;
  /** Generate weak ETags for successful GET responses. */
  etag?: boolean;
  /** Creates a server span per request; pass only when tracing is on. */
  tracer?: Tracer | undefined;
  /**
   * Called after every response with the route pattern (or `(unmatched)` /
   * `(preflight)`), the status and the duration in seconds. Used for metrics.
   */
  observe?:
    | ((method: string, route: string, status: number, seconds: number) => void)
    | undefined;
  /** Turn errors that are not `HttpError`s into ones, before falling back to 500. */
  errorMappers?: readonly ErrorMapper[];
  /** List internal (non-HTTP) causes in problem details. Never in production. */
  exposeInternalErrors?: boolean;
}

const KNOWN_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const REQUEST_ID = /^[\w.:-]{1,128}$/;
/** RFC 9110 token characters, for header names. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Characters not allowed in header values (as Node checks them). */
const INVALID_HEADER_VALUE = /[^\t\x20-\x7e\x80-\xff]/;

/** Classes (not object literals with getters) keep one hidden class for V8. */
class HandlerContext {
  constructor(
    readonly params: unknown,
    readonly query: unknown,
    readonly body: unknown,
    readonly request: HttpRequest,
    private readonly scope: RequestScope,
  ) {}

  get signal(): AbortSignal {
    return this.scope.signal;
  }
}

class MiddlewareContextImpl {
  readonly route: { readonly method: string; readonly path: string };

  constructor(
    readonly request: HttpRequest,
    route: CompiledRoute,
    private readonly scope: RequestScope,
  ) {
    this.route = { method: route.method, path: route.path };
  }

  get signal(): AbortSignal {
    return this.scope.signal;
  }
}

/**
 * Per-request state: the abort signal handlers see. The controller is only
 * created when something reads the signal, so requests that do not use it
 * pay nothing.
 */
class RequestScope {
  private controller: AbortController | undefined;
  private reason: unknown;
  /** The body as it arrives, for routes that stream it. */
  upload: AsyncIterable<Uint8Array> | undefined;

  constructor(private readonly sink: ResponseSink) {}

  get signal(): AbortSignal {
    if (this.controller === undefined) {
      this.controller = new AbortController();
      if (this.reason === undefined) {
        this.sink.onAbort(() =>
          this.abort(
            new DOMException('The client disconnected.', 'AbortError'),
          ),
        );
      } else {
        this.controller.abort(this.reason);
      }
    }
    return this.controller.signal;
  }

  abort(reason: unknown): void {
    if (this.reason === undefined) {
      this.reason = reason;
      this.controller?.abort(reason);
    }
  }
}

interface ValidationIssue {
  in: 'params' | 'query' | 'body';
  path: string;
  message: string;
}

const decoder = new TextDecoder();
const JSON_TYPE = /^application\/(?:[\w.+-]*\+)?json\b/i;
const FORM_TYPE = /^application\/x-www-form-urlencoded\b/i;
const MULTIPART_TYPE = /^multipart\/form-data\b/i;
const BODY_FORMATS: Record<BodyType, string> = {
  json: 'JSON (content-type: application/json)',
  form: 'a form (content-type: application/x-www-form-urlencoded)',
  multipart: 'multipart form data (content-type: multipart/form-data)',
};

/** Handles requests for a set of compiled routes, independent of transport. */
export class HttpEngine {
  private readonly router = new Router<CompiledRoute>();
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly accessLog: boolean;
  private readonly cors: CorsPolicy | undefined;
  private readonly requestIdHeader: string | undefined;
  private readonly requestTimeout: number;
  private readonly bodyLimit: number;
  private readonly trustProxy: number;
  private readonly securityHeaders: readonly (readonly [string, string])[];
  /** The security headers' names and values, for a plain indexed loop. */
  private readonly securityNames: readonly string[];
  private readonly securityValues: readonly string[];
  private readonly compressor: Compressor | undefined;
  private readonly observe: EngineOptions['observe'];
  private readonly etag: boolean;
  private readonly tracer: Tracer | undefined;
  private readonly errorMappers: readonly ErrorMapper[];
  private readonly exposeInternalErrors: boolean;
  /** Sinks a response (or an upgrade) has been handed to. */
  private inFlight = 0;
  private readonly webSockets = new Set<WebSocketSession>();
  /** Scopes of requests whose handlers are still running. */
  private readonly scopes = new Set<RequestScope>();
  /** Responses being streamed. */
  private readonly streams = new Set<ActiveStream>();
  private readonly sessionLifecycle = {
    opened: (session: WebSocketSession) => this.webSockets.add(session),
    closed: (session: WebSocketSession) => this.webSockets.delete(session),
  };
  private idle: PromiseWithResolvers<void> | undefined;
  /** Set while shutting down: responses ask clients to close the connection. */
  closing = false;

  constructor(
    readonly routes: readonly CompiledRoute[],
    options: EngineOptions,
  ) {
    this.injector = options.injector;
    this.logger = options.logger;
    this.accessLog = options.accessLog;
    this.cors = options.cors?.enabled === true ? options.cors : undefined;
    this.requestIdHeader = options.requestIdHeader;
    this.requestTimeout = options.requestTimeout ?? 0;
    this.bodyLimit = options.bodyLimit ?? 1024 * 1024;
    this.trustProxy = options.trustProxy ?? 0;
    this.securityHeaders = options.securityHeaders ?? [];
    // Checked once here, since send() adds them without checking.
    checkHeaders(Object.fromEntries(this.securityHeaders));
    this.securityNames = this.securityHeaders.map(([name]) => name);
    this.securityValues = this.securityHeaders.map(([, value]) => value);
    this.compressor = options.compressor;
    this.observe = options.observe;
    this.etag = options.etag ?? false;
    this.tracer = options.tracer;
    this.errorMappers = options.errorMappers ?? [];
    this.exposeInternalErrors = options.exposeInternalErrors ?? false;

    for (const route of routes) {
      this.router.add(route.method, route.path, route);
    }
  }

  /** Number of requests being handled. */
  get pending(): number {
    return this.inFlight;
  }

  /** The transport entry point. Never throws. */
  readonly handle = (request: HttpRequest, sink: ResponseSink): void => {
    this.inFlight += 1;
    request.trustedProxies = this.trustProxy;

    let work: Promise<void>;
    if (this.requestIdHeader === undefined) {
      work = this.traced(request, sink);
    } else {
      const incoming = request.headers[this.requestIdHeader];
      const id =
        incoming !== undefined && REQUEST_ID.test(incoming)
          ? incoming
          : randomUUID();
      request.id = id;
      // Everything logged while handling the request carries its id.
      work = withLogFields({ requestId: id }, () => this.traced(request, sink));
    }

    work.then(this.settled, (error: unknown) => {
      this.lastResort(error, request, sink);
      this.settled();
    });
  };

  /** Counts a request as finished. */
  private readonly settled = (): void => {
    this.inFlight -= 1;
    if (this.inFlight === 0) {
      this.idle?.resolve();
      this.idle = undefined;
    }
  };

  /**
   * The top of the chain: anything that escaped the pipeline (a failing
   * plugin, CORS policy or metrics hook) is logged, and answered with a 500
   * if nothing was sent yet, so no request is left hanging.
   */
  private lastResort(
    error: unknown,
    request: HttpRequest,
    sink: ResponseSink,
  ): void {
    this.logger.error('Request failed outside the pipeline', {
      method: request.method,
      path: request.path,
      err: error,
    });
    if (request.responded || sink.aborted) {
      return;
    }
    request.responded = true;
    try {
      const response = errorReply(HttpError.from(error));
      identifyProblem(response, request, undefined);
      const headers: Record<string, string> = { ...response.headers };
      if (request.id !== undefined && this.requestIdHeader !== undefined) {
        headers[this.requestIdHeader] = request.id;
      }
      sink.send(
        response.status,
        headers,
        JSON.stringify(response.body),
        request.method === 'HEAD',
      );
    } catch (failure) {
      this.logger.error('Could not send the last-resort response', {
        err: failure,
      });
    }
  }

  /** Open WebSocket connections. */
  get webSocketCount(): number {
    return this.webSockets.size;
  }

  /** Closes every open WebSocket, such as when shutting down. */
  closeWebSockets(code: number, reason: string): void {
    for (const session of [...this.webSockets]) {
      session.close(code, reason);
    }
  }

  /**
   * Aborts the signal of every request still being handled, such as when
   * shutdown has waited long enough for them.
   */
  abortRequests(reason: unknown): void {
    for (const scope of this.scopes) {
      scope.abort(reason);
    }
    for (const stream of this.streams) {
      // An event stream may end normally; anything else was cut short.
      stream.destroy = !stream.body.endOnShutdown;
      stream.controller.abort(reason);
    }
  }

  /**
   * Ends the streams that allow it (server-sent events) normally, such as
   * when shutting down: their clients reconnect to another instance.
   */
  endStreams(reason: unknown): void {
    for (const stream of this.streams) {
      if (stream.body.endOnShutdown) {
        stream.controller.abort(reason);
      }
    }
  }

  /** Responses being streamed. */
  get streamCount(): number {
    return this.streams.size;
  }

  /** Resolves once no request is being handled. */
  drain(): Promise<void> {
    if (this.inFlight === 0) {
      return Promise.resolve();
    }
    this.idle ??= Promise.withResolvers();
    return this.idle.promise;
  }

  /** Handles the request in a server span when tracing is on. */
  private traced(request: HttpRequest, sink: ResponseSink): Promise<void> {
    const { tracer } = this;
    if (tracer === undefined) {
      return this.process(request, sink, undefined);
    }
    return tracer.span(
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

  private async process(
    request: HttpRequest,
    sink: ResponseSink,
    span: Span | undefined,
  ): Promise<void> {
    const timed = this.accessLog || this.observe !== undefined;
    const started = timed ? performance.now() : 0;
    const { cors } = this;
    let route: CompiledRoute | undefined;
    let requestInjector: Injector | undefined;
    let scope: RequestScope | undefined;
    let response: Reply;

    if (cors !== undefined && cors.isPreflight(request)) {
      // No route has a NUL method, so this lists the methods the path supports.
      const methods = this.router.find('\0', request.path);
      response =
        methods.kind === 'method-not-allowed'
          ? cors.preflight(request, methods.allowed)
          : this.errorResponse(noRoute(request), request, undefined);
      identifyProblem(response, request, span?.traceId);
      const delivered = this.deliver(
        response,
        undefined,
        request,
        sink,
        this.injector,
        undefined,
      );
      response = delivered instanceof Reply ? delivered : await delivered;
      this.observe?.(
        methodLabel(request.method),
        '(preflight)',
        response.status,
        (performance.now() - started) / 1000,
      );
      return;
    }

    let pending: Promise<Reply> | undefined;
    const match = this.router.find(request.method, request.path);
    if (match.kind === 'found') {
      route = match.value;
      if (span !== undefined) {
        span.name = `${request.method} ${route.path}`;
        span.setAttribute('http.route', route.path);
      }
      try {
        if (
          route.websocket !== undefined &&
          request.headers['upgrade']?.toLowerCase() !== 'websocket'
        ) {
          throw websocketRequired();
        }
        if (route.providers.length > 0) {
          requestInjector = Injector.create({
            name: 'request',
            parent: this.injector,
            providers: [
              provide(HttpRequest, { useValue: request }),
              ...route.providers,
            ],
          });
        }
        const current = new RequestScope(sink);
        scope = current;
        this.scopes.add(current);
        if (route.upload !== undefined) {
          // Before anything is awaited: uWebSockets.js settles how it reads
          // the body when this synchronous part returns.
          current.upload = request.stream(route.upload.limit ?? this.bodyLimit);
        }
        pending = this.run(
          route,
          request,
          match.params,
          requestInjector ?? this.injector,
          current,
        );
        if (this.requestTimeout > 0) {
          // After a timeout, the handler may still be running.
          const settled = (): void => {
            this.scopes.delete(current);
          };
          pending.then(settled, settled);
          response = await this.withTimeout(pending, current, request, route);
        } else {
          try {
            response = await pending;
          } finally {
            this.scopes.delete(current);
          }
        }
      } catch (error) {
        response = this.errorResponse(error, request, route);
      }
    } else if (match.kind === 'method-not-allowed') {
      const allowed = match.allowed.join(', ');
      response = this.errorResponse(
        methodNotAllowed(
          `${request.method} is not allowed on ${request.path}; use ${allowed}.`,
          { headers: { allow: allowed } },
        ),
        request,
        undefined,
      );
    } else {
      response = this.errorResponse(noRoute(request), request, undefined);
    }

    let upgraded = false;
    if (response instanceof UpgradeReply) {
      if (route?.websocket !== undefined && sink.upgrade !== undefined) {
        // The connection keeps the request's providers until it closes.
        const injector = requestInjector;
        sink.upgrade(
          new WebSocketSession(
            route.path,
            route.websocket,
            response,
            injector ?? this.injector,
            this.logger,
            this.sessionLifecycle,
            injector === undefined
              ? undefined
              : () => this.releaseInjector(injector, undefined),
          ),
        );
        upgraded = true;
        request.responded = true;
      } else {
        response = this.errorResponse(websocketRequired(), request, route);
      }
    }

    if (span !== undefined) {
      span.setAttribute('http.response.status_code', response.status);
      if (response.status >= 500) {
        span.status = 'error';
      }
    }

    identifyProblem(response, request, span?.traceId);
    cors?.apply(request, response);
    if (request.id !== undefined && this.requestIdHeader !== undefined) {
      response.header(this.requestIdHeader, request.id);
    }
    if (!upgraded) {
      const delivered = this.deliver(
        response,
        route,
        request,
        sink,
        requestInjector ?? this.injector,
        scope,
      );
      response = delivered instanceof Reply ? delivered : await delivered;
      if (requestInjector !== undefined) {
        this.releaseInjector(requestInjector, pending);
      }
    }

    if (this.observe !== undefined) {
      this.observe(
        methodLabel(request.method),
        route?.path ?? '(unmatched)',
        response.status,
        (performance.now() - started) / 1000,
      );
    }

    if (this.accessLog) {
      this.logger.info('Request', {
        method: request.method,
        path: request.path,
        route: route?.path,
        status: response.status,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      });
    }
  }

  /** Destroys a request's injector once its handler has finished. */
  private releaseInjector(
    injector: Injector,
    pending: Promise<unknown> | undefined,
  ): void {
    // After a timeout the handler may still be running: clean up once it ends.
    void (pending ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => injector.destroy())
      .catch((error: unknown) => {
        this.logger.error('Failed to clean up request providers', {
          err: error,
        });
      });
  }

  /**
   * Sends a reply. If that fails (a body JSON cannot represent, an invalid
   * header, a failing serializer), sends a 500 instead, so the client always
   * gets an answer. Returns the reply that was sent.
   */
  private deliver(
    response: Reply,
    route: CompiledRoute | undefined,
    request: HttpRequest,
    sink: ResponseSink,
    injector: Injector,
    scope: RequestScope | undefined,
  ): Reply | Promise<Reply> {
    request.responded = true;
    let sent: Promise<void> | undefined;
    try {
      sent = this.send(response, route, request, sink, injector, scope);
    } catch (error) {
      return this.sendFailed(error, response, route, request, sink, injector);
    }
    // Most replies go out synchronously: no promise to wait for.
    return sent === undefined
      ? response
      : sent.then(
          () => response,
          (error: unknown) =>
            this.sendFailed(error, response, route, request, sink, injector),
        );
  }

  /** Sends a 500 instead of a reply that could not be sent. */
  private async sendFailed(
    error: unknown,
    response: Reply,
    route: CompiledRoute | undefined,
    request: HttpRequest,
    sink: ResponseSink,
    injector: Injector,
  ): Promise<Reply> {
    this.logger.error('Could not send the response; sent a 500 instead', {
      method: request.method,
      route: route?.path,
      status: response.status,
      err: error,
    });
    const fallback = errorReply(
      internalError('The response could not be sent.', {
        code: 'response_failed',
      }),
    );
    identifyProblem(fallback, request, undefined);
    this.cors?.apply(request, fallback);
    if (request.id !== undefined && this.requestIdHeader !== undefined) {
      fallback.header(this.requestIdHeader, request.id);
    }
    const sent = this.send(
      fallback,
      undefined,
      request,
      sink,
      injector,
      undefined,
    );
    if (sent !== undefined) {
      await sent;
    }
    return fallback;
  }

  /** Answers 503 and aborts the request's signal if it takes too long. */
  private async withTimeout(
    work: Promise<Reply>,
    scope: RequestScope,
    request: HttpRequest,
    route: CompiledRoute,
  ): Promise<Reply> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<Reply>((resolve) => {
      timer = setTimeout(() => {
        scope.abort(new DOMException('The request timed out.', 'TimeoutError'));
        this.logger.warn('Request timed out', {
          method: request.method,
          route: route.path,
          timeoutMs: this.requestTimeout,
        });
        resolve(
          this.errorResponse(
            serviceUnavailable('The request timed out.', {
              code: 'request_timeout',
            }),
            request,
            route,
          ),
        );
      }, this.requestTimeout);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runs middleware around the endpoint. Errors from the endpoint are already replies. */
  private run(
    route: CompiledRoute,
    request: HttpRequest,
    rawParams: string[],
    injector: Injector,
    scope: RequestScope,
  ): Promise<Reply> {
    const { middleware } = route;
    if (middleware.length === 0) {
      return this.endpoint(route, request, rawParams, injector, scope);
    }

    const context = new MiddlewareContextImpl(request, route, scope);
    // Every level resolves to a reply: an error thrown by middleware becomes
    // an error reply there, so middleware further out still sees a reply.
    const dispatch = async (index: number): Promise<Reply> => {
      const current = middleware[index];
      if (current === undefined) {
        return this.endpoint(route, request, rawParams, injector, scope);
      }
      let called = false;
      const next = (): Promise<Reply> => {
        if (called) {
          return Promise.reject(
            new Error('Middleware called next() more than once.'),
          );
        }
        called = true;
        return dispatch(index + 1);
      };
      try {
        const result: unknown = await runInInjectionContext(injector, () =>
          current(context, next),
        );
        if (!(result instanceof Reply)) {
          throw new TypeError(
            `Middleware must return a Reply (the one next() resolves to, or its own), but ${current.name || 'a middleware'} returned ${describeValue(result)}.`,
          );
        }
        return result;
      } catch (error) {
        return this.errorResponse(error, request, route);
      }
    };
    return dispatch(0);
  }

  private async endpoint(
    route: CompiledRoute,
    request: HttpRequest,
    rawParams: string[],
    injector: Injector,
    scope: RequestScope,
  ): Promise<Reply> {
    try {
      const issues: ValidationIssue[] = [];
      // Schemas usually validate synchronously: await only when they do not.
      let params = this.params(route, rawParams, issues);
      if (params instanceof Promise) {
        params = await params;
      }
      const rawQuery = parseQuery(request.query);
      let query: unknown = rawQuery;
      if (route.query !== undefined) {
        query = validate(route.query, rawQuery, 'query', issues);
        if (query instanceof Pending) {
          query = await query.result;
        }
      }
      const body =
        route.upload !== undefined
          ? this.upload(route.upload, request, scope)
          : route.body
            ? await this.body(route.body, route.bodyTypes, request, issues)
            : undefined;

      if (issues.length > 0) {
        throw badRequest(invalidRequestDetail(issues), {
          code: 'validation_failed',
          details: { issues },
        });
      }

      const result = runInInjectionContext(injector, () =>
        route.handler(
          new HandlerContext(params, query, body, request, scope) as never,
        ),
      );
      const value: unknown = result instanceof Promise ? await result : result;

      if (value instanceof Reply) {
        return value;
      }
      return value === undefined
        ? new Reply(204, undefined)
        : new Reply(200, value);
    } catch (error) {
      return this.errorResponse(error, request, route);
    }
  }

  /** Path parameters, decoded and validated; a promise only if a schema is asynchronous. */
  private params(
    route: CompiledRoute,
    values: string[],
    issues: ValidationIssue[],
  ): Record<string, unknown> | Promise<Record<string, unknown>> {
    const params = decodeParams(route.paramNames, values);
    const levels = route.paramLevels;
    for (let index = 0; index < levels.length; index += 1) {
      const output = validateLevel(levels[index] as ParamLevel, params, issues);
      if (output instanceof Pending) {
        return this.paramsLater(levels, index, output, params, issues);
      }
      if (output !== undefined) {
        Object.assign(params, output);
      }
    }
    return params;
  }

  /** The rest of `params()`, from a level whose schema is asynchronous. */
  private async paramsLater(
    levels: readonly ParamLevel[],
    from: number,
    pending: Pending,
    params: Record<string, unknown>,
    issues: ValidationIssue[],
  ): Promise<Record<string, unknown>> {
    let output = await pending.result;
    for (let index = from; ;) {
      if (output !== undefined) {
        Object.assign(params, output);
      }
      index += 1;
      if (index >= levels.length) {
        return params;
      }
      output = validateLevel(levels[index] as ParamLevel, params, issues);
      if (output instanceof Pending) {
        output = await output.result;
      }
    }
  }

  /** The streamed body for an `upload()` route, once its headers are checked. */
  private upload(
    spec: UploadBody,
    request: HttpRequest,
    scope: RequestScope,
  ): Upload {
    const type = request.headers['content-type'];
    if (!spec.accepts(type)) {
      throw new HttpError(
        415,
        `The request body must be ${(spec.types ?? []).join(' or ')}, not ${type === undefined || type === '' ? 'untyped' : type}.`,
        { code: 'unsupported_media_type' },
      );
    }
    const limit = spec.limit ?? this.bodyLimit;
    const declared = request.headers['content-length'];
    const length =
      declared !== undefined && /^\d+$/.test(declared)
        ? Number(declared)
        : undefined;
    if (length !== undefined && length > limit) {
      throw new HttpError(
        413,
        `The request body exceeds the limit of ${limit} bytes.`,
        { code: 'body_too_large' },
      );
    }
    return new Upload(
      scope.upload ?? request.stream(limit),
      type,
      length,
      scope.signal,
    );
  }

  private async body(
    schema: Schema,
    accepts: readonly BodyType[],
    request: HttpRequest,
    issues: ValidationIssue[],
  ): Promise<unknown> {
    const bytes = await request.body();
    let value: unknown;

    if (bytes.byteLength > 0) {
      const type = request.headers['content-type'] ?? '';
      const format = bodyType(type);
      if (format === undefined || !accepts.includes(format)) {
        const expected = accepts.map((name) => BODY_FORMATS[name]);
        throw new HttpError(
          415,
          `The request body must be ${expected.join(' or ')}, not ${type === '' ? 'untyped' : type}.`,
          { code: 'unsupported_media_type' },
        );
      }
      value =
        format === 'json'
          ? parseJson(bytes)
          : await parseForm(bytes, type, format);
    }

    const output = validate(schema, value, 'body', issues);
    return output instanceof Pending ? output.result : output;
  }

  /**
   * The error reply for anything thrown while handling a request: an
   * `HttpError` as it is, other errors through the error mappers, else a
   * 500 that keeps the original as its cause. Server errors are logged with
   * their whole cause chain.
   */
  private errorResponse(
    error: unknown,
    request: HttpRequest,
    route: CompiledRoute | undefined,
  ): Reply {
    const httpError = toHttpError(error, request, this.errorMappers);
    const fields = {
      method: request.method,
      route: route?.path,
      status: httpError.status,
      code: httpError.code,
    };
    if (httpError.status >= 500) {
      if (httpError === error) {
        this.logger.error('Request failed', { ...fields, err: httpError });
      } else if (
        httpError.cause === error &&
        httpError.code === 'internal_error'
      ) {
        this.logger.error('Unhandled error', { ...fields, err: error });
      } else {
        this.logger.error('Request failed', { ...fields, err: httpError });
      }
    } else if (httpError !== error) {
      this.logger.debug('Mapped an error to a client error', {
        ...fields,
        err: error,
      });
    }
    return errorReply(httpError, {
      exposeInternal: this.exposeInternalErrors,
    });
  }

  /**
   * Sends a reply. Returns a promise only when compression or streaming
   * makes it asynchronous.
   */
  private send(
    response: Reply,
    route: CompiledRoute | undefined,
    request: HttpRequest,
    sink: ResponseSink,
    injector: Injector,
    scope: RequestScope | undefined,
  ): Promise<void> | undefined {
    if (sink.aborted) {
      return undefined;
    }

    const { headers, body, status } = response;
    let payload: string | Uint8Array | undefined;
    // Only what the reply brings: the headers added below are known to be
    // valid (constants, configuration checked at startup, computed tags).
    checkHeaders(headers);

    if (body instanceof StreamBody) {
      headers['content-type'] ??= 'application/octet-stream';
      this.addSecurityHeaders(headers);
      if (this.closing) {
        headers['connection'] = 'close';
      }
      // No ETag or compression: the body is not known up front, and
      // compressing would hold chunks back.
      delete headers['content-length'];
      if (request.method === 'HEAD') {
        sink.send(status, headers, undefined, true, response.cookies);
        return undefined;
      }
      return this.pump(response, body, route, request, sink, injector, scope);
    } else if (body === undefined || (body === null && status === 204)) {
      payload = undefined;
    } else if (typeof body === 'string') {
      payload = body;
      headers['content-type'] ??= 'text/plain; charset=utf-8';
    } else if (body instanceof Uint8Array) {
      payload = body;
      headers['content-type'] ??= 'application/octet-stream';
    } else {
      // Problem details keep their shape whatever schema a route declares
      // for the status: a schema is for the route's own replies.
      const serialize =
        (isProblem(response) ? undefined : route?.serializers.get(status)) ??
        JSON.stringify;
      payload = serialize(body);
      if (typeof payload !== 'string') {
        throw new TypeError(
          `The response body could not be serialized as JSON (it is ${describeValue(body)}).`,
        );
      }
      headers['content-type'] ??= 'application/json';
    }

    this.addSecurityHeaders(headers);
    if (this.closing) {
      headers['connection'] = 'close';
    }

    const head = request.method === 'HEAD';

    // Conditional GET: honour ETags set by handlers, or generate them.
    if (
      status === 200 &&
      payload !== undefined &&
      (head || request.method === 'GET')
    ) {
      let tag = headers['etag'];
      if (tag === undefined && this.etag) {
        tag = weakEtag(payload);
        headers['etag'] = tag;
      }
      if (
        tag !== undefined &&
        etagMatches(request.headers['if-none-match'], tag)
      ) {
        delete headers['content-type'];
        sink.send(304, headers, undefined, head, response.cookies);
        return undefined;
      }
    }
    if (
      this.compressor !== undefined &&
      payload !== undefined &&
      !head &&
      status !== 204 &&
      status !== 304
    ) {
      return this.compressor
        .apply(request.headers['accept-encoding'], headers, payload)
        .then((compressed) => {
          if (!sink.aborted) {
            sink.send(status, headers, compressed, head, response.cookies);
          }
        });
    }

    sink.send(status, headers, payload, head, response.cookies);
    return undefined;
  }

  private addSecurityHeaders(headers: Record<string, string>): void {
    const names = this.securityNames;
    const values = this.securityValues;
    for (let index = 0; index < names.length; index += 1) {
      headers[names[index] as string] ??= values[index] as string;
    }
  }

  /**
   * Writes a streamed body as it is produced, waiting while the client is
   * slow. Stops when the client disconnects, and on shutdown. A body that
   * fails part-way closes the connection, so the client cannot mistake what
   * it got for the whole response. Never rejects.
   */
  private async pump(
    response: Reply,
    body: StreamBody,
    route: CompiledRoute | undefined,
    request: HttpRequest,
    sink: ResponseSink,
    injector: Injector,
    scope: RequestScope | undefined,
  ): Promise<void> {
    const active: ActiveStream = {
      body,
      controller: new AbortController(),
      destroy: false,
    };
    const { signal } = active.controller;
    this.streams.add(active);
    sink.onAbort(() =>
      active.controller.abort(
        new DOMException('The client disconnected.', 'AbortError'),
      ),
    );
    if (this.closing && body.endOnShutdown) {
      active.controller.abort(
        new DOMException('The server is shutting down.', 'AbortError'),
      );
    }
    const stopped = new Promise<'stopped'>((resolve) => {
      if (signal.aborted) {
        resolve('stopped');
      } else {
        signal.addEventListener('abort', () => resolve('stopped'), {
          once: true,
        });
      }
    });

    const out =
      sink.stream?.(response.status, response.headers, response.cookies) ??
      collect(sink, response);
    let iterator: AsyncIterator<StreamChunk> | undefined;
    let failed = false;
    try {
      const source = runInInjectionContext(injector, () => body.open(signal));
      iterator = source[Symbol.asyncIterator]();
      for (;;) {
        const next = await Promise.race([iterator.next(), stopped]);
        if (next === 'stopped' || next.done === true) {
          break;
        }
        const chunk: unknown = next.value;
        if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
          throw new TypeError(
            `A response stream must produce strings or Uint8Arrays, but it produced ${describeValue(chunk)}.`,
          );
        }
        // An empty chunk would end chunked encoding early on some transports.
        if (chunk.length === 0) {
          continue;
        }
        const wait = out.write(chunk);
        if (wait !== undefined) {
          await Promise.race([wait, stopped]);
        }
      }
    } catch (error) {
      // A source that stops by throwing once it is told to stop did not fail.
      if (!signal.aborted) {
        failed = true;
        this.logger.error('The response stream failed; closed the connection', {
          method: request.method,
          route: route?.path,
          err: error,
        });
      }
    } finally {
      this.streams.delete(active);
      active.controller.abort(
        new DOMException('The response ended.', 'AbortError'),
      );
      scope?.abort(signal.reason);
      // A generator waiting inside next() finishes its return() later.
      void Promise.resolve(iterator?.return?.()).catch(() => undefined);
      if (!sink.aborted) {
        if (failed || active.destroy) {
          out.destroy();
        } else {
          out.end();
        }
      }
    }
  }
}

interface ActiveStream {
  readonly body: StreamBody;
  readonly controller: AbortController;
  /** Close the connection instead of ending the response normally. */
  destroy: boolean;
}

/** For sinks that cannot stream: collects the body and sends it whole. */
function collect(sink: ResponseSink, response: Reply): ResponseStream {
  const chunks: Buffer[] = [];
  return {
    write(chunk) {
      chunks.push(Buffer.from(chunk));
      return undefined;
    },
    end() {
      sink.send(
        response.status,
        response.headers,
        Buffer.concat(chunks),
        false,
        response.cookies,
      );
    },
    destroy() {
      sink.send(
        500,
        { 'content-type': 'text/plain; charset=utf-8', connection: 'close' },
        'The response stream failed.',
        false,
      );
    },
  };
}

function bodyType(contentType: string): BodyType | undefined {
  if (JSON_TYPE.test(contentType)) return 'json';
  if (FORM_TYPE.test(contentType)) return 'form';
  if (MULTIPART_TYPE.test(contentType)) return 'multipart';
  return undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw badRequest(
      `The request body is not valid JSON: ${(error as Error).message}`,
      { code: 'invalid_json' },
    );
  }
}

/**
 * Parses a form or multipart body with the platform's parser, into an
 * object: text fields as strings, files as `File`s, repeated fields as
 * arrays.
 */
async function parseForm(
  bytes: Uint8Array,
  contentType: string,
  format: 'form' | 'multipart',
): Promise<Record<string, unknown>> {
  let form: FormData;
  try {
    form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    throw badRequest(
      format === 'multipart'
        ? 'The request body is not valid multipart/form-data (check the boundary in its content-type).'
        : 'The request body is not a valid form.',
      { code: 'invalid_form' },
    );
  }
  const fields: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [name, entry] of form) {
    const existing = fields[name];
    if (existing === undefined) {
      fields[name] = entry;
    } else if (Array.isArray(existing)) {
      existing.push(entry);
    } else {
      fields[name] = [existing, entry];
    }
  }
  return fields;
}

function noRoute(request: HttpRequest): HttpError {
  return notFound(`No route matches ${request.method} ${request.path}.`, {
    code: 'route_not_found',
  });
}

function websocketRequired(): HttpError {
  return new HttpError(
    426,
    'This endpoint only accepts WebSocket connections.',
    { code: 'websocket_required', headers: { upgrade: 'websocket' } },
  );
}

/** `The request is invalid: body.email: Invalid email (and 2 more).` */
function invalidRequestDetail(issues: readonly ValidationIssue[]): string {
  const [first] = issues as [ValidationIssue];
  const where = first.path === '' ? first.in : `${first.in}.${first.path}`;
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
  const message = first.message.replace(/\.$/, '');
  return `The request is invalid: ${where}: ${message}${more}.`;
}

/** A validation still running: the schema validates asynchronously. */
class Pending {
  constructor(readonly result: Promise<unknown>) {}
}

/**
 * The validated value (undefined when invalid, with `issues` added), or a
 * `Pending` when the schema is asynchronous.
 */
function validate(
  schema: Schema,
  value: unknown,
  location: ValidationIssue['in'],
  issues: ValidationIssue[],
): unknown {
  const result = schema['~standard'].validate(value);
  return result instanceof Promise
    ? new Pending(result.then((settled) => outcome(settled, location, issues)))
    : outcome(result, location, issues);
}

function validateLevel(
  level: ParamLevel,
  params: Record<string, unknown>,
  issues: ValidationIssue[],
): unknown {
  const input: Record<string, unknown> = {};
  for (const name of level.names) {
    input[name] = params[name];
  }
  return validate(level.schema, input, 'params', issues);
}

function outcome(
  result: Awaited<ReturnType<Schema['~standard']['validate']>>,
  location: ValidationIssue['in'],
  issues: ValidationIssue[],
): unknown {
  if (result.issues === undefined) {
    return result.value;
  }
  for (const issue of result.issues) {
    issues.push({
      in: location,
      path: issuePath(issue),
      message: issue.message,
    });
  }
  return undefined;
}

function issuePath(issue: StandardSchemaIssue): string {
  return (issue.path ?? [])
    .map((segment) =>
      String(typeof segment === 'object' ? segment.key : segment),
    )
    .join('.');
}

function decodeComponent(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    throw badRequest('The request path is not correctly URL-encoded.', {
      code: 'invalid_path_encoding',
    });
  }
}

/** Parses a query string; repeated keys become arrays. */
export function parseQuery(query: string): RawQuery {
  const result: RawQuery = Object.create(null) as RawQuery;
  if (query === '') {
    return result;
  }

  for (const pair of query.split('&')) {
    if (pair === '') {
      continue;
    }
    const equals = pair.indexOf('=');
    const key = decodeQueryComponent(
      equals === -1 ? pair : pair.slice(0, equals),
    );
    const value =
      equals === -1 ? '' : decodeQueryComponent(pair.slice(equals + 1));
    const existing = result[key];
    if (existing === undefined) {
      result[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  }

  return result;
}

function decodeQueryComponent(value: string): string {
  const spaced = value.includes('+') ? value.replaceAll('+', ' ') : value;
  if (!spaced.includes('%')) {
    return spaced;
  }
  try {
    return decodeURIComponent(spaced);
  } catch {
    throw badRequest('The query string is not correctly URL-encoded.');
  }
}

/**
 * Throws for header names or values a transport would reject (Node) or write
 * as they are (uWebSockets.js, a refused WebSocket upgrade), which would let
 * a value containing a line break inject headers.
 */
/** Path parameters by name, percent-decoded. */
function decodeParams(
  names: readonly string[],
  values: readonly string[],
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (let index = 0; index < names.length; index += 1) {
    params[names[index] as string] = decodeComponent(values[index] as string);
  }
  return params;
}

function checkHeaders(headers: Readonly<Record<string, string>>): void {
  for (const name in headers) {
    const value = headers[name];
    if (!HEADER_NAME.test(name)) {
      throw new TypeError(
        `Invalid response header name ${JSON.stringify(name)}.`,
      );
    }
    if (typeof value !== 'string' || INVALID_HEADER_VALUE.test(value)) {
      throw new TypeError(
        `Invalid value for the response header "${name}": ${JSON.stringify(value)}.`,
      );
    }
  }
}

function describeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === 'object') {
    return `an instance of ${value.constructor?.name ?? 'Object'}`;
  }
  return `a ${typeof value}`;
}

/** Bounded method values for metric labels. */
function methodLabel(method: string): string {
  return KNOWN_METHODS.has(method) ? method : 'OTHER';
}
