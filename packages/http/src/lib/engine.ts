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
import { Router } from './router.js';
import type { BodyType, RawQuery } from './routes.js';
import { StreamBody, type StreamChunk } from './streaming.js';
import { Upload, type UploadBody } from './upload.js';
import { UpgradeReply, WebSocketSession } from './websocket.js';

type Schema = StandardSchemaV1;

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
  observe?:
    | ((method: string, route: string, status: number, seconds: number) => void)
    | undefined;
  errorMappers?: readonly ErrorMapper[];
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
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const INVALID_HEADER_VALUE = /[^\t\x20-\x7e\x80-\xff]/;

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

class RequestScope {
  private controller: AbortController | undefined;
  private reason: unknown;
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
  private readonly securityNames: readonly string[];
  private readonly securityValues: readonly string[];
  private readonly compressor: Compressor | undefined;
  private readonly observe: EngineOptions['observe'];
  private readonly etag: boolean;
  private readonly tracer: Tracer | undefined;
  private readonly errorMappers: readonly ErrorMapper[];
  private readonly exposeInternalErrors: boolean;
  private inFlight = 0;
  private readonly webSockets = new Set<WebSocketSession>();
  private readonly scopes = new Set<RequestScope>();
  private readonly streams = new Set<ActiveStream>();
  private readonly sessionLifecycle = {
    opened: (session: WebSocketSession) => this.webSockets.add(session),
    closed: (session: WebSocketSession) => this.webSockets.delete(session),
  };
  private idle: PromiseWithResolvers<void> | undefined;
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

  get pending(): number {
    return this.inFlight;
  }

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
      work = withLogFields({ requestId: id }, () => this.traced(request, sink));
    }

    work.then(this.settled, (error: unknown) => {
      this.lastResort(error, request, sink);
      this.settled();
    });
  };

  private readonly settled = (): void => {
    this.inFlight -= 1;
    if (this.inFlight === 0) {
      this.idle?.resolve();
      this.idle = undefined;
    }
  };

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
    } catch (caughtError) {
      this.logger.error('Could not send the last-resort response', {
        err: caughtError,
      });
    }
  }

  get webSocketCount(): number {
    return this.webSockets.size;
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
    for (const stream of this.streams) {
      stream.destroy = !stream.body.endOnShutdown;
      stream.controller.abort(reason);
    }
  }

  endStreams(reason: unknown): void {
    for (const stream of this.streams) {
      if (stream.body.endOnShutdown) {
        stream.controller.abort(reason);
      }
    }
  }

  get streamCount(): number {
    return this.streams.size;
  }

  drain(): Promise<void> {
    if (this.inFlight === 0) {
      return Promise.resolve();
    }
    this.idle ??= Promise.withResolvers();
    return this.idle.promise;
  }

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

    if (cors?.isPreflight(request) === true) {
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

  private releaseInjector(
    injector: Injector,
    pending: Promise<unknown> | undefined,
  ): void {
    void Promise.allSettled([pending])
      .then(() => injector.destroy())
      .catch((error: unknown) => {
        this.logger.error('Failed to clean up request providers', {
          err: error,
        });
      });
  }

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
    return sent === undefined
      ? response
      : sent.then(
          () => response,
          (error: unknown) =>
            this.sendFailed(error, response, route, request, sink, injector),
        );
  }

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
    const dispatch = async (index: number): Promise<Reply> => {
      const current = middleware.at(index);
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
            `Middleware must return a Reply (the one next() resolves to, or its own), but ${current.name === '' ? 'a middleware' : current.name} returned ${describeValue(result)}.`,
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
      let body: unknown;
      if (route.upload !== undefined) {
        body = this.upload(route.upload, request, scope);
      } else if (route.body !== undefined) {
        body = await this.body(route.body, route.bodyTypes, request, issues);
      }

      if (issues.length > 0) {
        throw badRequest(invalidRequestDetail(issues), {
          code: 'validation_failed',
          details: { issues },
        });
      }

      const result = runInInjectionContext(injector, () =>
        route.handler(new HandlerContext(params, query, body, request, scope)),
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

  private params(
    route: CompiledRoute,
    values: string[],
    issues: ValidationIssue[],
  ): Record<string, unknown> | Promise<Record<string, unknown>> {
    const params = decodeParams(route.paramNames, values);
    const levels = route.paramLevels;
    for (let index = 0; index < levels.length; index += 1) {
      const output = validateLevel(levels[index], params, issues);
      if (output instanceof Pending) {
        return this.paramsLater(levels, index, output, params, issues);
      }
      if (output !== undefined) {
        Object.assign(params, output);
      }
    }
    return params;
  }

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
      output = validateLevel(levels[index], params, issues);
      if (output instanceof Pending) {
        output = await output.result;
      }
    }
  }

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
    checkHeaders(headers);

    if (body instanceof StreamBody) {
      headers['content-type'] ??= 'application/octet-stream';
      this.addSecurityHeaders(headers);
      if (this.closing) {
        headers['connection'] = 'close';
      }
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

    if (
      status === 200 &&
      payload !== undefined &&
      (head || request.method === 'GET')
    ) {
      let tag = headers['etag'] as string | undefined;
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
      headers[names[index]] ??= values[index];
    }
  }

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
        if (chunk.length === 0) {
          continue;
        }
        const wait = out.write(chunk);
        if (wait !== undefined) {
          await Promise.race([wait, stopped]);
        }
      }
    } catch (error) {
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
      void Promise.resolve(iterator?.return?.()).catch((error: unknown) => {
        this.logger.warn('A response body failed to close', { err: error });
      });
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
  destroy: boolean;
}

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
  if (JSON_TYPE.test(contentType)) {
    return 'json';
  }
  if (FORM_TYPE.test(contentType)) {
    return 'form';
  }
  if (MULTIPART_TYPE.test(contentType)) {
    return 'multipart';
  }
  return undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw badRequest(
      `The request body is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error, code: 'invalid_json' },
    );
  }
}

async function parseForm(
  bytes: Uint8Array,
  contentType: string,
  format: 'form' | 'multipart',
): Promise<Record<string, unknown>> {
  let form: FormData;
  try {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- request bodies are never backed by a SharedArrayBuffer.
    form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- the body is already read within bodyLimit, so parsing it in memory is bounded.
    }).formData();
  } catch (error) {
    throw badRequest(
      format === 'multipart'
        ? 'The request body is not valid multipart/form-data (check the boundary in its content-type).'
        : 'The request body is not a valid form.',
      { cause: error, code: 'invalid_form' },
    );
  }
  const fields: Record<string, unknown> = { __proto__: null };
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

function invalidRequestDetail(issues: readonly ValidationIssue[]): string {
  const first = issues.at(0);
  if (first === undefined) {
    return 'The request is not valid.';
  }
  const where = first.path === '' ? first.in : `${first.in}.${first.path}`;
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
  const message = first.message.replace(/\.$/, '');
  return `The request is invalid: ${where}: ${message}${more}.`;
}

class Pending {
  constructor(readonly result: Promise<unknown>) {}
}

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
  } catch (error) {
    throw badRequest('The request path is not correctly URL-encoded.', {
      cause: error,
      code: 'invalid_path_encoding',
    });
  }
}

export function parseQuery(query: string): RawQuery {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an empty object fits any record; no prototype keeps keys such as __proto__ plain data.
  const result = Object.create(null) as RawQuery;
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
    const existing = result[key] as RawQuery[string] | undefined;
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
  } catch (error) {
    throw badRequest('The query string is not correctly URL-encoded.', {
      cause: error,
    });
  }
}

function decodeParams(
  names: readonly string[],
  values: readonly string[],
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (let index = 0; index < names.length; index += 1) {
    params[names[index]] = decodeComponent(values[index]);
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
    const constructor: unknown = Reflect.get(value, 'constructor');
    return `an instance of ${typeof constructor === 'function' ? constructor.name : 'Object'}`;
  }
  return `a ${typeof value}`;
}

function methodLabel(method: string): string {
  return KNOWN_METHODS.has(method) ? method : 'OTHER';
}
