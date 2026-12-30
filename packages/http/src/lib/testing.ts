import type {
  InferSchemaOutput,
  StandardSchemaIssue,
  StandardSchemaV1,
} from '@tessellation/core';

import type { HttpEngine } from './engine.js';
import { HttpRequest, type ResponseSink } from './request.js';

type QueryValue = string | number | boolean;

/** Query parameters; arrays repeat the name and `undefined` values are left out. */
export type TestQuery = Readonly<
  Record<string, QueryValue | readonly QueryValue[] | undefined>
>;

/** A request body. */
export type TestBody = string | Uint8Array | URLSearchParams | FormData;

export interface TestRequestInit {
  method?: string;
  /** Path, optionally with a query string: `/users?page=2`. */
  path: string;
  /** Query parameters, appended to any query string in `path`. */
  query?: TestQuery;
  headers?: Record<string, string>;
  /** The body: text or bytes, sent as-is, or a form, sent with its content type unless one is set. */
  body?: TestBody;
  /** A value sent as a JSON body, with `content-type: application/json` unless set. */
  json?: unknown;
  remoteAddress?: string;
}

export interface TestJson {
  /** The body parsed as JSON. */
  (): unknown;
  /** The body parsed as JSON and validated by `schema`; throws when it doesn't match. */
  <Schema extends StandardSchemaV1>(schema: Schema): InferSchemaOutput<Schema>;
}

export interface TestResponse {
  status: number;
  /** Lower-case header names. */
  headers: Record<string, string>;
  /** `Set-Cookie` values, one per cookie (including one set as a header). */
  cookies: string[];
  body: Buffer;
  /** True when a streamed body failed part-way and the connection was closed. */
  incomplete: boolean;
  text: () => string;
  json: TestJson;
}

export class TestRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly queryString: string;
  readonly headers: Record<string, string | undefined>;
  readonly remoteAddress: string;
  private readonly bytes: Promise<Uint8Array>;

  constructor(init: TestRequestInit) {
    super();
    const queryStart = init.path.indexOf('?');
    this.method = (init.method ?? 'GET').toUpperCase();
    this.path = queryStart === -1 ? init.path : init.path.slice(0, queryStart);
    this.queryString = joinQuery(
      queryStart === -1 ? '' : init.path.slice(queryStart + 1),
      init.query,
    );
    this.remoteAddress = init.remoteAddress ?? '127.0.0.1';
    this.headers = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      this.headers[name.toLowerCase()] = value;
    }
    this.bytes = this.encodeBody(init);
  }

  body(): Promise<Uint8Array> {
    return this.bytes;
  }

  private encodeBody({ body, json }: TestRequestInit): Promise<Uint8Array> {
    if (json !== undefined) {
      if (body !== undefined) {
        throw new TypeError('A test request takes `body` or `json`, not both.');
      }
      if (isForm(json)) {
        throw new TypeError(
          'A test request takes a form as `body`, not `json`.',
        );
      }
      this.headers['content-type'] ??= 'application/json';
      return Promise.resolve(Buffer.from(JSON.stringify(json)));
    }
    if (isForm(body)) {
      const encoded = new Response(body);
      this.headers['content-type'] ??=
        encoded.headers.get('content-type') ?? undefined;
      return encoded.bytes();
    }
    return Promise.resolve(
      typeof body === 'string'
        ? Buffer.from(body)
        : (body ?? new Uint8Array(0)),
    );
  }
}

function isForm(value: unknown): value is URLSearchParams | FormData {
  return value instanceof URLSearchParams || value instanceof FormData;
}

function joinQuery(existing: string, query: TestQuery | undefined): string {
  const params = new URLSearchParams(existing);
  for (const [name, value] of Object.entries(query ?? {})) {
    const values: readonly QueryValue[] =
      value === undefined || Array.isArray(value) ? (value ?? []) : [value];
    for (const item of values) {
      params.append(name, String(item));
    }
  }
  return query === undefined ? existing : params.toString();
}

function parseJson(bytes: Buffer, schema?: StandardSchemaV1): unknown {
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  if (schema === undefined) {
    return value;
  }
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) {
    throw new TypeError('json() needs a schema that validates synchronously.');
  }
  return validated(result);
}

/**
 * Reads a response's JSON body and validates it with `schema`, rejecting
 * when it doesn't match.
 *
 * ```ts
 * const project = await readJson(client.post('/api/projects', { name }), Project);
 * expect(project.name).toBe(name);
 * ```
 */
export async function readJson<Schema extends StandardSchemaV1>(
  response: Response | Promise<Response>,
  schema: Schema,
): Promise<InferSchemaOutput<Schema>> {
  const value: unknown = await (await response).json();

  return validated(await schema['~standard'].validate(value));
}

function validated(
  result: Awaited<ReturnType<StandardSchemaV1['~standard']['validate']>>,
): unknown {
  if (result.issues !== undefined) {
    const issues = result.issues.map(describeIssue).join('; ');
    throw new TypeError(
      `The response body does not match the schema: ${issues}`,
    );
  }
  return result.value;
}

export function dispatch(
  engine: HttpEngine,
  init: TestRequestInit,
  signal?: AbortSignal,
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', () => {
      reject(abortReason(signal));
    });
    engine.handle(new TestRequest(init), testSink(resolve, signal));
  });
}

export function abortReason({ reason }: AbortSignal): Error {
  return reason instanceof Error
    ? reason
    : new DOMException('The request was aborted.', 'AbortError');
}

interface Received {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Buffer;
  readonly cookies: readonly string[];
  readonly incomplete: boolean;
}

function testSink(
  resolve: (response: TestResponse) => void,
  signal: AbortSignal | undefined,
): ResponseSink {
  const finish = (received: Received): void => {
    resolve(testResponse(received));
  };
  return {
    get aborted() {
      return signal?.aborted ?? false;
    },
    onAbort: (handler) => {
      signal?.addEventListener('abort', handler, { once: true });
    },
    send({ status, headers, body, head, cookies = [] }) {
      const bytes = toBuffer(head ? undefined : body);
      finish({ status, headers, bytes, cookies, incomplete: false });
    },
    stream(status, headers, cookies = []) {
      const chunks: Buffer[] = [];
      const end = (incomplete: boolean): void => {
        const bytes = Buffer.concat(chunks);
        finish({ status, headers, bytes, cookies, incomplete });
      };
      return {
        write(chunk) {
          chunks.push(Buffer.from(chunk));
          return undefined;
        },
        end: () => {
          end(false);
        },
        destroy: () => {
          end(true);
        },
      };
    },
  };
}

function describeIssue(issue: StandardSchemaIssue): string {
  const path = (issue.path ?? [])
    .map((segment) => (typeof segment === 'object' ? segment.key : segment))
    .map(String)
    .join('.');
  return path === '' ? issue.message : `${path}: ${issue.message}`;
}

function testResponse({
  status,
  headers,
  bytes,
  cookies,
  incomplete,
}: Received): TestResponse {
  return {
    status,
    headers: { ...headers },
    cookies: setCookies(headers, cookies),
    body: bytes,
    incomplete,
    text: () => bytes.toString('utf8'),

    json: (schema?: StandardSchemaV1) => parseJson(bytes, schema),
  };
}

export function setCookies(
  headers: Readonly<Record<string, string>>,
  cookies: readonly string[] = [],
): string[] {
  const own = headers['set-cookie'] as string | undefined;
  return [...(own === undefined ? [] : [own]), ...cookies];
}

function toBuffer(body: string | Uint8Array | undefined): Buffer {
  if (body === undefined) {
    return Buffer.alloc(0);
  }
  return typeof body === 'string'
    ? Buffer.from(body)
    : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}
