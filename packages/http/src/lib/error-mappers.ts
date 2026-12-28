import { InjectionToken, provide, type Provider } from '@tessellation/core';

import { asHttpError, HttpError } from './errors.js';
import { isJsonObject } from './json.js';
import { type HttpRequest, keepRequest } from './request.js';

/** Converts a thrown error to an `HttpError`, or returns undefined to pass. */
export type ErrorMapper = (
  error: unknown,
  request: HttpRequest,
) => HttpError | undefined;

/**
 * Maps errors of one class to an `HttpError`.
 *
 * ```ts
 * provideErrorMappers(mapError(OutOfStock, (error) => conflict(error.message)));
 * ```
 */
export function mapError<E>(
  type: abstract new (...args: never[]) => E,
  map: (error: E, request: HttpRequest) => HttpError,
): ErrorMapper {
  return (error, request) =>
    error instanceof type ? map(error, request) : undefined;
}

export const HTTP_ERROR_MAPPERS = new InjectionToken<ErrorMapper[]>(
  'HTTP_ERROR_MAPPERS',
);

/** Registers error mappers. */
export function provideErrorMappers(...mappers: ErrorMapper[]): Provider[] {
  return mappers.map((mapper) =>
    provide(HTTP_ERROR_MAPPERS, { useValue: mapper, multi: true }),
  );
}

export function toHttpError(
  error: unknown,
  request: HttpRequest,
  mappers: readonly ErrorMapper[],
): HttpError {
  if (error instanceof HttpError) {
    return error;
  }
  for (const mapper of mappers) {
    let mapped: HttpError | undefined;
    try {
      mapped = mapper(error, keepRequest(request));
    } catch (caughtError) {
      return new HttpError(500, 'An error mapper failed.', {
        cause: new AggregateError(
          [caughtError, error],
          'An error mapper failed.',
        ),
        code: 'internal_error',
      });
    }
    if (mapped !== undefined) {
      if (!(mapped instanceof HttpError)) {
        return new HttpError(500, 'An error mapper failed.', {
          cause: new TypeError(
            'An error mapper returned something other than an HttpError.',
            { cause: error },
          ),
          code: 'internal_error',
        });
      }
      if (mapped.cause === undefined && mapped !== error) {
        Object.defineProperty(mapped, 'cause', {
          value: error,
          writable: true,
          configurable: true,
        });
      }
      return mapped;
    }
  }
  return declaredProblem(error) ?? asHttpError(error);
}

const HTTP_PROBLEM = Symbol.for('tessellation.http-problem');

function declaredProblem(error: unknown): HttpError | undefined {
  const problem: unknown =
    error instanceof Error && HTTP_PROBLEM in error
      ? error[HTTP_PROBLEM]
      : undefined;
  if (!isJsonObject(problem) || typeof problem['status'] !== 'number') {
    return undefined;
  }
  const { status, code, detail } = problem;
  return new HttpError(status, textOf(detail), {
    cause: error,
    ...(typeof code === 'string' ? { code } : {}),
  });
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
