import type { StandardSchemaV1 } from '../config/standard-schema.js';
import { errorMessage } from '../util/errors.js';
import { HttpClientError } from './http-client-error.js';
import type { PreparedRequest } from './options.js';

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const ERROR_BODY_LIMIT = 2048;

export function failure(
  request: PreparedRequest,
  error: unknown,
  timedOut: boolean,
): unknown {
  if (request.options.signal?.aborted === true) {
    return error;
  }
  if (timedOut) {
    return new HttpClientError(
      `${describe(request)} timed out after ${request.timeout}ms.`,
      { ...details(request), kind: 'timeout', retryable: true, cause: error },
    );
  }
  const reason =
    error instanceof Error && error.cause !== undefined ? error.cause : error;
  return new HttpClientError(
    `${describe(request)} failed: ${errorMessage(reason)}`,
    { ...details(request), kind: 'network', retryable: true, cause: error },
  );
}

export function circuitOpen(
  request: PreparedRequest,
  retryAfter: number | undefined,
): HttpClientError {
  const wait =
    retryAfter === undefined
      ? 'while a probe request is out'
      : `for another ${String(Math.ceil(retryAfter / 1000))}s`;
  return new HttpClientError(
    `${describe(request)} was not sent: the circuit is open ${wait}.`,
    {
      ...details(request),
      kind: 'circuit_open',
      retryable: false,
      ...(retryAfter === undefined ? {} : { retryAfter }),
    },
  );
}

export function overloaded(
  request: PreparedRequest,
  reason: string,
): HttpClientError {
  return new HttpClientError(`${describe(request)} was not sent: ${reason}.`, {
    ...details(request),
    kind: 'overloaded',
    retryable: false,
  });
}

export async function statusError(
  request: PreparedRequest,
  response: Response,
): Promise<HttpClientError> {
  const body = await errorBody(response);
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
  const statusText =
    response.statusText === '' ? '' : ` ${response.statusText}`;
  return new HttpClientError(
    `${describe(request)} answered ${response.status}${statusText}.`,
    {
      ...details(request),
      kind: 'status',
      retryable: RETRYABLE_STATUSES.has(response.status),
      status: response.status,
      ...(body === '' ? {} : { body }),
      ...(retryAfter === undefined ? {} : { retryAfter }),
    },
  );
}

export async function parseJson(
  request: PreparedRequest,
  response: Response,
): Promise<unknown> {
  const text = await response.text();
  if (text.trim() === '') {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new HttpClientError(
      `${describe(request)} answered with a body that is not JSON.`,
      {
        ...details(request),
        kind: 'invalid_response',
        retryable: false,
        status: response.status,
        cause: error,
      },
    );
  }
}

export async function validateBody<T>(
  request: PreparedRequest,
  schema: StandardSchemaV1<unknown, T>,
  value: unknown,
): Promise<T> {
  const result = await schema['~standard'].validate(value);
  if (result.issues === undefined) {
    return result.value;
  }
  const first = result.issues.at(0);
  const path = (first?.path ?? []).map((segment) =>
    String(typeof segment === 'object' ? segment.key : segment),
  );
  const where = path.length === 0 ? '' : ` at ${path.join('.')}`;
  throw new HttpClientError(
    `${describe(request)} answered with an unexpected body${where}: ${first?.message ?? 'invalid'}`,
    {
      ...details(request),
      kind: 'invalid_response',
      retryable: false,
      issues: result.issues,
    },
  );
}

async function errorBody(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, ERROR_BODY_LIMIT);
  } catch (error) {
    return `(unreadable: ${errorMessage(error)})`;
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) {
    return undefined;
  }
  if (/^\s*\d+\s*$/.test(header)) {
    return Number(header) * 1000;
  }
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function describe(request: PreparedRequest): string {
  return `${request.client}: ${request.method} ${request.target}`;
}

function details(request: PreparedRequest): {
  client: string;
  method: string;
  url: string;
} {
  return {
    client: request.client,
    method: request.method,
    url: request.target,
  };
}
