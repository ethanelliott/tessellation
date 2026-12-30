import type { Logger, Span } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import type { CorsPolicies } from './cors-policies.js';
import { asHttpError, internalError } from './errors.js';
import { errorReply, identifyProblem } from './problem-details.js';
import type { Reply } from './reply.js';
import type { Delivery } from './request-scope.js';
import {
  type HttpRequest,
  requestState,
  type ResponseSink,
} from './request.js';
import type { ResponseWriter } from './response-writer.js';

export interface ResponderOptions {
  readonly logger: Logger;
  readonly cors: CorsPolicies;
  readonly requestIdHeader: string | undefined;
  readonly writer: ResponseWriter;
}

interface Answered {
  readonly request: HttpRequest;
  readonly route: CompiledRoute | undefined;
  readonly span: Span | undefined;
}

export class Responder {
  private readonly logger: Logger;
  private readonly cors: CorsPolicies;
  private readonly requestIdHeader: string | undefined;
  private readonly writer: ResponseWriter;

  constructor(options: ResponderOptions) {
    this.logger = options.logger;
    this.cors = options.cors;
    this.requestIdHeader = options.requestIdHeader;
    this.writer = options.writer;
  }

  annotate({ request, route, span }: Answered, response: Reply): Reply {
    if (span !== undefined) {
      span.setAttribute('http.response.status_code', response.status);
      if (response.status >= 500) {
        span.status = 'error';
      }
    }
    identifyProblem(response, request, span?.traceId);
    return this.addRequestId(
      request,
      this.cors.apply(request, response, route),
    );
  }

  deliver(delivery: Delivery, response: Reply): Reply | Promise<Reply> {
    requestState(delivery.request).responded = true;
    let sent: Promise<void> | undefined;
    try {
      sent = this.writer.send(delivery, response);
    } catch (error) {
      return this.sendFailed(delivery, response, error);
    }
    return sent === undefined
      ? response
      : sent.then(
          () => response,
          (error: unknown) => this.sendFailed(delivery, response, error),
        );
  }

  lastResort(error: unknown, request: HttpRequest, sink: ResponseSink): void {
    this.logger.error('Request failed outside the pipeline', {
      method: request.method,
      path: request.path,
      err: error,
    });
    if (requestState(request).responded || sink.aborted) {
      return;
    }
    requestState(request).responded = true;
    try {
      const problem = errorReply(asHttpError(error));
      identifyProblem(problem, request, undefined);
      const response = this.addRequestId(request, problem);
      sink.send({
        status: response.status,
        headers: response.headers,
        body: JSON.stringify(response.body),
        head: request.method === 'HEAD',
      });
    } catch (caughtError) {
      this.logger.error('Could not send the last-resort response', {
        err: caughtError,
      });
    }
  }

  private addRequestId(request: HttpRequest, response: Reply): Reply {
    return request.id === undefined || this.requestIdHeader === undefined
      ? response
      : response.header(this.requestIdHeader, request.id);
  }

  private async sendFailed(
    delivery: Delivery,
    response: Reply,
    error: unknown,
  ): Promise<Reply> {
    const { request, route } = delivery;
    this.logger.error('Could not send the response; sent a 500 instead', {
      method: request.method,
      route: route?.path,
      status: response.status,
      err: error,
    });
    const problem = errorReply(
      internalError('The response could not be sent.', {
        code: 'response_failed',
      }),
    );
    identifyProblem(problem, request, undefined);
    const fallback = this.addRequestId(
      request,
      this.cors.apply(request, problem, route),
    );
    const sent = this.writer.send(
      { ...delivery, route: undefined, scope: undefined },
      fallback,
    );
    if (sent !== undefined) {
      await sent;
    }
    return fallback;
  }
}
