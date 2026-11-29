import {
  Injector,
  type Logger,
  provide,
  runInInjectionContext,
  type StandardSchemaIssue,
  type StandardSchemaV1,
} from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import type { CorsPolicy } from './cors.js';
import { badRequest, errorReply, HttpError, problem } from './errors.js';
import { Reply } from './reply.js';
import { HttpRequest, type ResponseSink } from './request.js';
import { Router } from './router.js';
import type { RawQuery } from './routes.js';

type Schema = StandardSchemaV1;

export interface EngineOptions {
  /** The application injector; request injectors are its children. */
  injector: Injector;
  logger: Logger;
  accessLog: boolean;
  /** Applied to every response, and answers preflight requests. */
  cors?: CorsPolicy | undefined;
}

interface ValidationIssue {
  in: 'params' | 'query' | 'body';
  path: string;
  message: string;
}

const decoder = new TextDecoder();
const JSON_TYPE = /^application\/(?:[\w.+-]*\+)?json\b/i;

/** Handles requests for a set of compiled routes, independent of transport. */
export class HttpEngine {
  private readonly router = new Router<CompiledRoute>();
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly accessLog: boolean;
  private readonly cors: CorsPolicy | undefined;
  private inFlight = 0;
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
    this.process(request, sink)
      .catch((error: unknown) => {
        this.logger.error('Failed to send response', { err: error });
      })
      .finally(() => {
        this.inFlight -= 1;
        if (this.inFlight === 0) {
          this.idle?.resolve();
          this.idle = undefined;
        }
      });
  };

  /** Resolves once no request is being handled. */
  drain(): Promise<void> {
    if (this.inFlight === 0) {
      return Promise.resolve();
    }
    this.idle ??= Promise.withResolvers();
    return this.idle.promise;
  }

  private async process(
    request: HttpRequest,
    sink: ResponseSink,
  ): Promise<void> {
    const started = this.accessLog ? performance.now() : 0;
    const { cors } = this;
    let route: CompiledRoute | undefined;
    let requestInjector: Injector | undefined;
    let response: Reply;

    if (cors !== undefined && cors.isPreflight(request)) {
      // No route has a NUL method, so this lists the methods the path supports.
      const methods = this.router.find('\0', request.path);
      response =
        methods.kind === 'method-not-allowed'
          ? cors.preflight(request, methods.allowed)
          : problem(404);
      this.send(response, undefined, request, sink);
      return;
    }

    const match = this.router.find(request.method, request.path);
    if (match.kind === 'found') {
      route = match.value;
      try {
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
        response = await this.run(
          route,
          request,
          match.params,
          requestInjector ?? this.injector,
        );
      } catch (error) {
        response = this.errorResponse(error, request, route);
      }
    } else if (match.kind === 'method-not-allowed') {
      response = problem(
        405,
        undefined,
        {},
        { allow: match.allowed.join(', ') },
      );
    } else {
      response = problem(404);
    }

    cors?.apply(request, response);
    this.send(response, route, request, sink);

    if (requestInjector !== undefined) {
      requestInjector.destroy().catch((error: unknown) => {
        this.logger.error('Failed to clean up request providers', {
          err: error,
        });
      });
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

  /** Runs middleware around the endpoint. Errors from the endpoint are already replies. */
  private run(
    route: CompiledRoute,
    request: HttpRequest,
    rawParams: string[],
    injector: Injector,
  ): Promise<Reply> {
    const { middleware } = route;
    if (middleware.length === 0) {
      return this.endpoint(route, request, rawParams, injector);
    }

    const context = {
      request,
      route: { method: route.method, path: route.path },
    };
    const dispatch = async (index: number): Promise<Reply> => {
      const current = middleware[index];
      if (current === undefined) {
        return this.endpoint(route, request, rawParams, injector);
      }
      return runInInjectionContext(injector, () =>
        current(context, () => dispatch(index + 1)),
      );
    };
    return dispatch(0);
  }

  private async endpoint(
    route: CompiledRoute,
    request: HttpRequest,
    rawParams: string[],
    injector: Injector,
  ): Promise<Reply> {
    try {
      const issues: ValidationIssue[] = [];
      const params = await this.params(route, rawParams, issues);
      const rawQuery = parseQuery(request.query);
      const query = route.query
        ? await validate(route.query, rawQuery, 'query', issues)
        : rawQuery;
      const body = route.body
        ? await this.body(route.body, request, issues)
        : undefined;

      if (issues.length > 0) {
        throw badRequest('The request is invalid.', { details: { issues } });
      }

      const result = runInInjectionContext(injector, () =>
        route.handler({ params, query, body, request }),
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

  private async params(
    route: CompiledRoute,
    values: string[],
    issues: ValidationIssue[],
  ): Promise<Record<string, unknown>> {
    const params: Record<string, unknown> = {};
    const names = route.paramNames;

    for (let index = 0; index < names.length; index += 1) {
      params[names[index] as string] = decodeComponent(values[index] as string);
    }

    for (const level of route.paramLevels) {
      const input: Record<string, unknown> = {};
      for (const name of level.names) {
        input[name] = params[name];
      }
      const output = await validate(level.schema, input, 'params', issues);
      if (output !== undefined) {
        Object.assign(params, output);
      }
    }

    return params;
  }

  private async body(
    schema: Schema,
    request: HttpRequest,
    issues: ValidationIssue[],
  ): Promise<unknown> {
    const bytes = await request.body();
    let value: unknown;

    if (bytes.byteLength > 0) {
      const type = request.headers['content-type'] ?? '';
      if (!JSON_TYPE.test(type)) {
        throw new HttpError(
          415,
          'The request body must be JSON (content-type: application/json).',
        );
      }
      try {
        value = JSON.parse(decoder.decode(bytes));
      } catch {
        throw badRequest('The request body is not valid JSON.');
      }
    }

    return validate(schema, value, 'body', issues);
  }

  private errorResponse(
    error: unknown,
    request: HttpRequest,
    route: CompiledRoute | undefined,
  ): Reply {
    if (error instanceof HttpError) {
      if (error.status >= 500) {
        this.logger.error('Request failed', {
          method: request.method,
          route: route?.path,
          err: error,
        });
      }
      return errorReply(error);
    }

    this.logger.error('Unhandled error', {
      method: request.method,
      route: route?.path,
      err: error,
    });
    return problem(500);
  }

  private send(
    response: Reply,
    route: CompiledRoute | undefined,
    request: HttpRequest,
    sink: ResponseSink,
  ): void {
    if (sink.aborted) {
      return;
    }

    const { headers, body, status } = response;
    let payload: string | Uint8Array | undefined;

    if (body === undefined || (body === null && status === 204)) {
      payload = undefined;
    } else if (typeof body === 'string') {
      payload = body;
      headers['content-type'] ??= 'text/plain; charset=utf-8';
    } else if (body instanceof Uint8Array) {
      payload = body;
      headers['content-type'] ??= 'application/octet-stream';
    } else {
      const serialize = route?.serializers.get(status) ?? JSON.stringify;
      payload = serialize(body);
      headers['content-type'] ??= 'application/json';
    }

    if (this.closing) {
      headers['connection'] = 'close';
    }

    sink.send(status, headers, payload, request.method === 'HEAD');
  }
}

async function validate(
  schema: Schema,
  value: unknown,
  location: ValidationIssue['in'],
  issues: ValidationIssue[],
): Promise<unknown> {
  let result = schema['~standard'].validate(value);
  if (result instanceof Promise) {
    result = await result;
  }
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
    throw badRequest('The request path is not correctly URL-encoded.');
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
