import { type Logger, runInInjectionContext } from '@tessellation/core';

import { describeValue } from './describe.js';
import type { ErrorResponder } from './error-responder.js';
import { badRequest, serviceUnavailable } from './errors.js';
import { Reply } from './reply.js';
import { openUpload, readBody } from './request-body.js';
import {
  HandlerContext,
  type HandlerInputs,
  MiddlewareContextImpl,
  type RouteCall,
} from './request-scope.js';
import {
  invalidRequestDetail,
  parseQuery,
  Pending,
  validate,
  validateParams,
  type ValidationIssue,
} from './validation.js';

export interface RunnerOptions {
  readonly errors: ErrorResponder;
  readonly logger: Logger;
  /** Milliseconds; 0 for no timeout. */
  readonly requestTimeout: number;
  readonly bodyLimit: number;
}

/** Calls a matched route: its middleware, input validation and handler. */
export class RouteRunner {
  private readonly errors: ErrorResponder;
  private readonly logger: Logger;
  private readonly requestTimeout: number;
  private readonly bodyLimit: number;

  constructor(options: RunnerOptions) {
    this.errors = options.errors;
    this.logger = options.logger;
    this.requestTimeout = options.requestTimeout;
    this.bodyLimit = options.bodyLimit;
  }

  /** Runs the middleware chain and handler. Errors become problem replies. */
  run(call: RouteCall): Promise<Reply> {
    const { middleware } = call.route;
    if (middleware.length === 0) {
      return this.endpoint(call);
    }

    const context = new MiddlewareContextImpl(call);
    const step = async (index: number): Promise<Reply> => {
      const current = middleware.at(index);
      if (current === undefined) {
        return this.endpoint(call);
      }
      let called = false;
      const next = (): Promise<Reply> => {
        if (called) {
          return Promise.reject(
            new Error('Middleware called next() more than once.'),
          );
        }
        called = true;
        return step(index + 1);
      };
      try {
        const result: unknown = await runInInjectionContext(call.injector, () =>
          current(context, next),
        );
        if (!(result instanceof Reply)) {
          throw new TypeError(
            `Middleware must return a Reply (the one next() resolves to, or its own), but ${current.name === '' ? 'a middleware' : current.name} returned ${describeValue(result)}.`,
          );
        }
        return result;
      } catch (error) {
        return this.errors.reply(error, call.request, call.route);
      }
    };
    return step(0);
  }

  /** Whether runs race the request timeout. */
  get timed(): boolean {
    return this.requestTimeout > 0;
  }

  /** The reply to a run, or a 503 once the request timeout passes. */
  withTimeout(work: Promise<Reply>, call: RouteCall): Promise<Reply> {
    return this.timed ? this.race(work, call) : work;
  }

  private async race(work: Promise<Reply>, call: RouteCall): Promise<Reply> {
    const { request, route, scope } = call;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<Reply>((resolve) => {
      timer = setTimeout(() => {
        scope.abort(new DOMException('The request timed out.', 'TimeoutError'));
        this.logger.warn('Request timed out', {
          method: request.method,
          route: route.path,
          timeoutMs: this.requestTimeout,
        });
        const error = serviceUnavailable('The request timed out.', {
          code: 'request_timeout',
        });
        resolve(this.errors.reply(error, request, route));
      }, this.requestTimeout);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async endpoint(call: RouteCall): Promise<Reply> {
    const { route } = call;
    try {
      let inputs = this.inputs(call);
      if (inputs instanceof Promise) {
        inputs = await inputs;
      }
      const result = runInInjectionContext(call.injector, () =>
        route.handler(new HandlerContext(inputs, call)),
      );
      const value: unknown = result instanceof Promise ? await result : result;
      if (value instanceof Reply) {
        return value;
      }
      return value === undefined
        ? new Reply(204, undefined)
        : new Reply(200, value);
    } catch (error) {
      return this.errors.reply(error, call.request, route);
    }
  }

  /**
   * Validates the path parameters, then the query, then the body. Throws a
   * 400 listing every issue. Synchronous unless a schema or the body is not.
   */
  private inputs(call: RouteCall): HandlerInputs | Promise<HandlerInputs> {
    const issues: ValidationIssue[] = [];
    const params = validateParams(call.route, call.rawParams, issues);
    return params instanceof Promise
      ? params.then((resolved) => this.queryAndBody(call, resolved, issues))
      : this.queryAndBody(call, params, issues);
  }

  private queryAndBody(
    call: RouteCall,
    params: unknown,
    issues: ValidationIssue[],
  ): HandlerInputs | Promise<HandlerInputs> {
    const { route, request } = call;
    let query: unknown = parseQuery(request.query);
    if (route.query !== undefined) {
      query = validate(route.query, query, { location: 'query', issues });
    }
    if (query instanceof Pending || route.body !== undefined) {
      return this.bodyLater(call, { params, query, issues });
    }
    const body =
      route.upload === undefined
        ? undefined
        : openUpload(route.upload, call, this.bodyLimit);
    return checked({ params, query, body }, issues);
  }

  private async bodyLater(
    call: RouteCall,
    { params, query, issues }: PartialInputs,
  ): Promise<HandlerInputs> {
    const { route, request } = call;
    const validQuery = query instanceof Pending ? await query.result : query;
    let body: unknown;
    if (route.upload !== undefined) {
      body = openUpload(route.upload, call, this.bodyLimit);
    } else if (route.body !== undefined) {
      body = await readBody(route, request, issues);
    }
    return checked({ params, query: validQuery, body }, issues);
  }
}

/** Inputs validated so far; the query may still be pending. */
interface PartialInputs {
  readonly params: unknown;
  readonly query: unknown;
  readonly issues: ValidationIssue[];
}

function checked(
  inputs: HandlerInputs,
  issues: readonly ValidationIssue[],
): HandlerInputs {
  if (issues.length > 0) {
    throw badRequest(invalidRequestDetail(issues), {
      code: 'validation_failed',
      details: { issues },
    });
  }
  return inputs;
}
