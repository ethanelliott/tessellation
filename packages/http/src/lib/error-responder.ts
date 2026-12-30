import type { Logger } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import { type ErrorMapper, toHttpError } from './error-mappers.js';
import { HttpError, notFound } from './errors.js';
import { errorReply } from './problem-details.js';
import type { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

export interface ErrorResponderOptions {
  readonly logger: Logger;
  readonly errorMappers?: readonly ErrorMapper[] | undefined;
  readonly exposeInternalErrors?: boolean | undefined;
  readonly errorStacks?: boolean | undefined;
}

export class ErrorResponder {
  private readonly logger: Logger;
  private readonly errorMappers: readonly ErrorMapper[];
  private readonly exposeInternalErrors: boolean;
  private readonly stacks: boolean;

  constructor(options: ErrorResponderOptions) {
    this.logger = options.logger;
    this.errorMappers = options.errorMappers ?? [];
    this.exposeInternalErrors = options.exposeInternalErrors ?? false;
    this.stacks = options.errorStacks ?? false;
  }

  reply(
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
      const unhandled =
        httpError !== error &&
        httpError.cause === error &&
        httpError.code === 'internal_error';
      if (unhandled) {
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
    return this.replyTo(httpError, error);
  }

  replyTo(httpError: HttpError, error: unknown = httpError): Reply {
    return errorReply(httpError, {
      exposeInternal: this.exposeInternalErrors || this.stacks,
      stackOf: this.stacks ? error : undefined,
    });
  }
}

export function noRoute(request: HttpRequest): HttpError {
  return notFound(`No route matches ${request.method} ${request.path}.`, {
    code: 'route_not_found',
  });
}

export function websocketRequired(): HttpError {
  return new HttpError(
    426,
    'This endpoint only accepts WebSocket connections.',
    { code: 'websocket_required', headers: { upgrade: 'websocket' } },
  );
}
