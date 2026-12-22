import type {
  CallOptions,
  Client,
  EndpointsOf,
  HeaderValues,
  QueryValue,
} from './client-types.js';
import { encodeParam } from './path-param.js';

type Fetch = (input: Request) => Promise<Response>;
type HeaderSource = HeaderValues | (() => HeaderValues | Promise<HeaderValues>);
type BodyValue = RequestInit['body'];

export interface ClientOptions {
  /** Headers sent with every request, or a function that returns them, such as a fresh token. */
  headers?: HeaderSource;
  /** Sends the requests. Defaults to the global `fetch`. */
  fetch?: Fetch;
}

interface SendOptions extends CallOptions {
  params?: Readonly<Record<string, string | number>>;
  query?: Readonly<Record<string, QueryValue>>;
  body?: unknown;
}

/** A response with a status outside 2xx, thrown by a client from `createClient()`. */
export class HttpClientError extends Error {
  override readonly name = 'HttpClientError';
  readonly status: number;

  constructor(
    request: Request,
    readonly response: Response,
    /** The decoded body: problem details for errors the server answers. */
    readonly body: unknown,
  ) {
    super(
      `${request.method} ${request.url} answered ${response.status}: ${describe(body, response)}`,
    );
    this.status = response.status;
  }
}

function describe(body: unknown, response: Response): string {
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    return String(body.detail);
  }
  return response.statusText;
}

/**
 * A client whose paths, parameters, query, body and result are typed from
 * the routes the server serves. Pass the type of a route tree, or a union of
 * trees, and the URL they are served under, including the server's prefix.
 * Statuses outside 2xx throw an {@link HttpClientError}; a reply with no body
 * resolves to `undefined`. It runs in browsers and imports no server code.
 *
 * @example
 * ```ts
 * import { createClient } from '@tessellation/http/client';
 * import type { projectRoutes } from './projects/project-routes.js';
 *
 * const api = createClient<typeof projectRoutes>('https://example.com/api', {
 *   headers: () => ({ authorization: `Bearer ${token()}` }),
 * });
 * const project = await api.get('/projects/:projectId', {
 *   params: { projectId },
 * });
 * await api.post('/projects', { body: { name: 'Launch' } });
 * ```
 */
export function createClient<Routes>(
  baseUrl: string | URL,
  options: ClientOptions = {},
): Client<EndpointsOf<Routes>> {
  const base = String(baseUrl).replace(/\/+$/, '');
  const send = async (
    method: string,
    path: string,
    call: SendOptions = {},
  ): Promise<unknown> => {
    const url = `${base}${fillPath(path, call.params ?? {})}${search(call.query)}`;
    const request = new Request(url, {
      method,
      headers: await headersFor(options.headers, call),
      body: encodeBody(call.body),
      signal: call.signal,
    });
    return decode(request, await (options.fetch ?? fetch)(request));
  };
  const call =
    (method: string) =>
    (path: string, options?: SendOptions): Promise<unknown> =>
      send(method, path, options);
  const calls = {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each call sends what its path's route accepts; the types are only checked at the call site.
  return calls as Client<EndpointsOf<Routes>>;
}

function fillPath(
  pattern: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return pattern.replace(
    /([:*])([^/]*)/g,
    (_match, kind: string, name: string) => {
      const key = kind === '*' && name === '' ? '*' : name;
      const value = Object.hasOwn(params, key) ? params[key] : undefined;
      if (value === undefined) {
        throw new TypeError(
          `The path ${pattern} needs the "${key}" parameter.`,
        );
      }
      const encoded = encodeParam(value, kind === '*' ? 'wildcard' : 'param');
      if (encoded === undefined) {
        throw new TypeError(
          `The "${key}" parameter of ${pattern} cannot be ${JSON.stringify(value)}: it would address another path.`,
        );
      }
      return encoded;
    },
  );
}

function search(query: Readonly<Record<string, QueryValue>> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of [value].flat()) {
      if (item !== undefined) {
        params.append(key, String(item));
      }
    }
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

async function headersFor(
  source: HeaderSource | undefined,
  call: SendOptions,
): Promise<Headers> {
  const headers = new Headers(
    typeof source === 'function' ? await source() : source,
  );
  for (const [name, value] of new Headers(call.headers)) {
    headers.set(name, value);
  }
  if (isJsonBody(call.body) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return headers;
}

function isRawBody(body: unknown): body is FormData | Blob | URLSearchParams {
  return (
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof URLSearchParams
  );
}

function isJsonBody(body: unknown): boolean {
  return body !== undefined && !isRawBody(body);
}

function encodeBody(body: unknown): BodyValue {
  if (body === undefined) {
    return undefined;
  }
  return isRawBody(body) ? body : JSON.stringify(body);
}

async function decode(request: Request, response: Response): Promise<unknown> {
  const body = await readBody(response);
  if (!response.ok) {
    throw new HttpClientError(request, response, body);
  }
  return body;
}

async function readBody(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (text === '') {
    return undefined;
  }
  return /[/+]json\b/.test(type) ? JSON.parse(text) : text;
}
