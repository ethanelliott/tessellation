import { type Logger, runInInjectionContext } from '@tessellation/core';

import { describeValue } from './describe.js';
import type { ErrorResponder } from './error-responder.js';
import { badRequest, serviceUnavailable } from './errors.js';
import { toReply } from './plain-reply.js';
import { Reply } from './reply.js';
import { openUpload, readBody } from './request-body.js';
import { RequestDeadlines } from './request-deadlines.js';
import {
  HandlerContext,
  type HandlerInputs,
  MiddlewareContextImpl,
  type RouteCall,
} from './request-scope.js';
import { ResponseChecks } from './response-checks.js';
import {
  invalidRequestDetail,
  parseQuery,
  Pending,
  validate,
  validateParams,
  ValidationIssues,
} from './validation.js';

export interface RunnerOptions {
  readonly errors: ErrorResponder;
  readonly logger: Logger;
  readonly requestTimeout: number;
  readonly bodyLimit: number;
  readonly checkResponses: boolean;
}

export class RouteRunner {
  private readonly errors: ErrorResponder;
  private readonly logger: Logger;
  private readonly requestTimeout: number;
  private readonly deadlines = new Map<number, RequestDeadlines>();
  private readonly bodyLimit: number;
  private readonly checks: ResponseChecks | undefined;

  constructor(options: RunnerOptions) {
    this.errors = options.errors;
    this.logger = options.logger;
    this.requestTimeout = options.requestTimeout;
    this.bodyLimit = options.bodyLimit;
    this.checks = options.checkResponses ? new ResponseChecks() : undefined;
  }

  run(call: RouteCall): Reply | Promise<Reply> {
    const { middleware } = call.route;
    if (middleware.length === 0) {
      return this.endpoint(call);
    }

    const context = new MiddlewareContextImpl(call);
    const step = async (index: number): Promise<Reply> => {
      const current = middleware.at(index);
      if (current === undefined) {
        return await this.endpoint(call);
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
        return this.failed(call, error);
      }
    };
    return step(0);
  }

  withTimeout(work: Promise<Reply>, call: RouteCall): Promise<Reply> {
    const timeout = this.timeoutOf(call);
    if (timeout === 0) {
      return work;
    }
    return new Promise((resolve, reject) => {
      const done = this.deadlinesAfter(timeout).add(() =>
        resolve(this.timedOut(call)),
      );
      work.then(
        (reply) => {
          done();
          resolve(reply);
        },
        (error: unknown) => {
          done();
          reject(error);
        },
      );
    });
  }

  private timeoutOf({ route }: RouteCall): number {
    return route.requestTimeout ?? this.requestTimeout;
  }

  private deadlinesAfter(timeout: number): RequestDeadlines {
    let deadlines = this.deadlines.get(timeout);
    if (deadlines === undefined) {
      deadlines = new RequestDeadlines(timeout);
      this.deadlines.set(timeout, deadlines);
    }
    return deadlines;
  }

  private timedOut(call: RouteCall): Reply {
    const { request, route, scope } = call;
    scope.abort(new DOMException('The request timed out.', 'TimeoutError'));
    this.logger.warn('Request timed out', {
      method: request.method,
      route: route.path,
      timeoutMs: this.timeoutOf(call),
    });
    const error = serviceUnavailable('The request timed out.', {
      code: 'request_timeout',
    });
    return this.errors.reply(error, request, route);
  }

  private endpoint(call: RouteCall): Reply | Promise<Reply> {
    try {
      const inputs = this.inputs(call);
      const result =
        inputs instanceof Promise
          ? inputs.then((resolved) => this.handle(call, resolved))
          : this.handle(call, inputs);
      return result instanceof Promise
        ? result.then(
            (value: unknown) => this.answer(call, value),
            (error: unknown) => this.failed(call, error),
          )
        : this.replyOf(call, result);
    } catch (error) {
      return this.failed(call, error);
    }
  }

  private replyOf({ route }: RouteCall, value: unknown): Reply {
    const reply = toReply(value, route);
    return this.checks === undefined ? reply : this.checks.verify(reply, route);
  }

  private answer(call: RouteCall, value: unknown): Reply {
    try {
      return this.replyOf(call, value);
    } catch (error) {
      return this.failed(call, error);
    }
  }

  private handle(call: RouteCall, inputs: HandlerInputs): unknown {
    return runInInjectionContext(call.injector, () =>
      call.route.handler(new HandlerContext(inputs, call)),
    );
  }

  private failed({ request, route, scope }: RouteCall, error: unknown): Reply {
    const interrupted = scope.interrupted(error);
    return interrupted === undefined
      ? this.errors.reply(error, request, route)
      : this.errors.replyTo(interrupted);
  }

  private inputs(call: RouteCall): HandlerInputs | Promise<HandlerInputs> {
    const issues = new ValidationIssues();
    const params = validateParams(call.route, call.rawParams, issues);
    return params instanceof Promise
      ? params.then((resolved) => this.queryAndBody(call, resolved, issues))
      : this.queryAndBody(call, params, issues);
  }

  private queryAndBody(
    call: RouteCall,
    params: unknown,
    issues: ValidationIssues,
  ): HandlerInputs | Promise<HandlerInputs> {
    const { route, request } = call;
    let query: unknown = parseQuery(request.queryString);
    if (route.query !== undefined) {
      query = validate(route.query, query, { location: 'query', issues });
    }
    if (query instanceof Pending || route.body !== undefined) {
      return this.bodyLater(call, { params, query, issues });
    }
    const body =
      route.upload === undefined
        ? undefined
        : openUpload(route.upload, call, route.bodyLimit ?? this.bodyLimit);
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
      body = openUpload(route.upload, call, route.bodyLimit ?? this.bodyLimit);
    } else if (route.body !== undefined) {
      body = await readBody(route, request, issues);
    }
    return checked({ params, query: validQuery, body }, issues);
  }
}

interface PartialInputs {
  readonly params: unknown;
  readonly query: unknown;
  readonly issues: ValidationIssues;
}

function checked(
  inputs: HandlerInputs,
  issues: ValidationIssues,
): HandlerInputs {
  if (issues.count > 0) {
    throw badRequest(invalidRequestDetail(issues), {
      code: 'validation_failed',
      details: { issues: issues.listed },
    });
  }
  return inputs;
}
