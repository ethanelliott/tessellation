import type { Logger, Span } from '@tessellation/core';

import type { CorsPolicy } from './cors.js';
import {
  errorReply,
  HttpError,
  identifyProblem,
  internalError,
} from './errors.js';
import type { Reply } from './reply.js';
import type { Delivery } from './request-scope.js';
import type { HttpRequest, ResponseSink } from './request.js';
import type { ResponseWriter } from './response-writer.js';

export interface ResponderOptions {
  readonly logger: Logger;
  readonly cors: CorsPolicy | undefined;
  readonly requestIdHeader: string | undefined;
  readonly writer: ResponseWriter;
}

/** Finishes replies (problem ids, CORS, request id) and sends them, falling back to a 500. */
export class Responder {
  private readonly logger: Logger;
  private readonly cors: CorsPolicy | undefined;
  private readonly requestIdHeader: string | undefined;
  private readonly writer: ResponseWriter;

  constructor(options: ResponderOptions) {
    this.logger = options.logger;
    this.cors = options.cors;
    this.requestIdHeader = options.requestIdHeader;
    this.writer = options.writer;
  }

  /** Adds the span status, problem identifiers, CORS headers and request id. */
  annotate(
    request: HttpRequest,
    response: Reply,
    span: Span | undefined,
  ): void {
    if (span !== undefined) {
      span.setAttribute('http.response.status_code', response.status);
      if (response.status >= 500) {
        span.status = 'error';
      }
    }
    identifyProblem(response, request, span?.traceId);
    this.cors?.apply(request, response);
    this.addRequestId(request, response);
  }

  /** Sends the reply, or a 500 if it cannot be sent. Resolves to what was sent. */
  deliver(delivery: Delivery, response: Reply): Reply | Promise<Reply> {
    delivery.request.responded = true;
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

  /** Answers a request whose handling failed outside the pipeline, if it can. */
  lastResort(error: unknown, request: HttpRequest, sink: ResponseSink): void {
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
      this.addRequestId(request, response);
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

  private addRequestId(request: HttpRequest, response: Reply): void {
    if (request.id !== undefined && this.requestIdHeader !== undefined) {
      response.header(this.requestIdHeader, request.id);
    }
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
    const fallback = errorReply(
      internalError('The response could not be sent.', {
        code: 'response_failed',
      }),
    );
    identifyProblem(fallback, request, undefined);
    this.cors?.apply(request, fallback);
    this.addRequestId(request, fallback);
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
