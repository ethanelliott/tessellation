import { Injector, provide } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import { HttpRequest, type ResponseSink } from './request.js';

/** The cancellation of one request, and the stream of its upload, if any. */
export class RequestScope {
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

/** A matched route being called for a request. */
export interface RouteCall {
  readonly route: CompiledRoute;
  readonly request: HttpRequest;
  readonly injector: Injector;
  readonly scope: RequestScope;
  readonly rawParams: readonly string[];
}

/** Where a reply goes, and what it is sent with. */
export interface Delivery {
  readonly request: HttpRequest;
  readonly sink: ResponseSink;
  readonly route: CompiledRoute | undefined;
  readonly injector: Injector;
  readonly scope: RequestScope | undefined;
}

/** The validated inputs a handler receives. */
export interface HandlerInputs {
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;
}

export class HandlerContext {
  readonly params: unknown;
  readonly query: unknown;
  readonly body: unknown;
  readonly request: HttpRequest;

  constructor(
    inputs: HandlerInputs,
    private readonly call: RouteCall,
  ) {
    this.params = inputs.params;
    this.query = inputs.query;
    this.body = inputs.body;
    this.request = call.request;
  }

  get signal(): AbortSignal {
    return this.call.scope.signal;
  }
}

export class MiddlewareContextImpl {
  readonly request: HttpRequest;
  readonly route: { readonly method: string; readonly path: string };

  constructor(private readonly call: RouteCall) {
    this.request = call.request;
    this.route = { method: call.route.method, path: call.route.path };
  }

  get signal(): AbortSignal {
    return this.call.scope.signal;
  }
}

/** An injector for the request's own providers, if the route has any. */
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
      provide(HttpRequest, { useValue: request }),
      ...route.providers,
    ],
  });
}
