import { Injector, type Logger, provide } from '@tessellation/core';
import { isAbortOf } from '@tessellation/core/integration';

import type { CompiledRoute } from './compile.js';
import { HttpError, serviceUnavailable } from './errors.js';
import { HttpRequest, keepRequest, type ResponseSink } from './request.js';

const CLIENT_LEFT = 499;

export class RequestScope {
  private controller: AbortController | undefined;
  private reason: unknown;
  upload: AsyncIterable<Uint8Array> | undefined;
  outlasting: Promise<unknown> | undefined;

  constructor(private readonly sink: ResponseSink) {}

  get signal(): AbortSignal {
    if (this.controller === undefined) {
      this.controller = new AbortController();
      if (this.reason !== undefined) {
        this.controller.abort(this.reason);
      } else if (this.sink.aborted) {
        this.disconnected();
      } else {
        this.sink.onAbort(() => this.disconnected());
      }
    }
    return this.controller.signal;
  }

  private disconnected(): void {
    this.abort(new DOMException('The client disconnected.', 'AbortError'));
  }

  interrupted(error: unknown): HttpError | undefined {
    if (
      this.controller === undefined ||
      !isAbortOf(error, this.controller.signal)
    ) {
      return undefined;
    }
    return this.sink.aborted
      ? new HttpError(CLIENT_LEFT, 'The client disconnected.', {
          code: 'client_disconnected',
          cause: error,
        })
      : serviceUnavailable('The request was interrupted.', {
          code: 'request_interrupted',
          cause: error,
        });
  }

  abort(reason: unknown): void {
    if (this.reason === undefined) {
      this.reason = reason;
      this.controller?.abort(reason);
    }
  }
}

export interface RouteCall {
  readonly route: CompiledRoute;
  readonly request: HttpRequest;
  readonly injector: Injector;
  readonly scope: RequestScope;
  readonly rawParams: readonly string[];
}

export interface Delivery {
  readonly request: HttpRequest;
  readonly sink: ResponseSink;
  readonly route: CompiledRoute | undefined;
  readonly injector: Injector;
  readonly scope: RequestScope | undefined;
}

export interface HandlerInputs {
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;
}

export class HandlerContext {
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;

  constructor(
    inputs: HandlerInputs,
    private readonly call: RouteCall,
  ) {
    this.params = inputs.params;
    this.query = inputs.query;
    this.body = inputs.body;
  }

  get request(): HttpRequest {
    return keepRequest(this.call.request);
  }

  get signal(): AbortSignal {
    return this.call.scope.signal;
  }
}

export class MiddlewareContextImpl {
  readonly request: HttpRequest;
  readonly route: { readonly method: string; readonly path: string };

  constructor(private readonly call: RouteCall) {
    this.request = keepRequest(call.request);
    this.route = { method: call.route.method, path: call.route.path };
  }

  get signal(): AbortSignal {
    return this.call.scope.signal;
  }

  get rawParams(): readonly string[] {
    return this.call.rawParams;
  }

  outlast(work: Promise<unknown>): void {
    this.call.scope.outlasting = work;
  }

  get compiledRoute(): CompiledRoute {
    return this.call.route;
  }
}

export function requestInjector(
  route: CompiledRoute,
  request: HttpRequest,
  parent: Injector,
): Injector | undefined {
  if (route.providers.length === 0) {
    return undefined;
  }
  return Injector.create({
    name: 'request',
    parent,
    providers: [
      provide(HttpRequest, { useValue: keepRequest(request) }),
      ...route.providers,
    ],
  });
}

export function releaseInjector(
  injector: Injector,
  logger: Logger,
  pending?: Promise<unknown>,
): void {
  void Promise.allSettled([pending])
    .then(() => injector.destroy())
    .catch((error: unknown) => {
      logger.error('Failed to clean up request providers', { err: error });
    });
}
