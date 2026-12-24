import { HttpClientError } from './client-error.js';
import { clientEvents, type EventsOptions } from './client-events.js';
import {
  ClientSocket,
  type SocketHandlers,
  type SocketOptions,
  socketUrl,
} from './client-socket.js';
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
  /**
   * Opens the WebSockets of `connect()`. Defaults to `new WebSocket()`, which
   * sends cookies but none of `headers`: browsers have no way to.
   */
  webSocket?: (url: string, protocols: string[]) => WebSocket;
}

interface SendOptions extends CallOptions {
  params?: Readonly<Record<string, string | number>>;
  query?: Readonly<Record<string, QueryValue>>;
  body?: unknown;
}

type ConnectOptions = SendOptions &
  SocketHandlers<unknown, unknown> &
  SocketOptions;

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
 * for await (const { event, data } of api.events('/projects/events')) {
 *   show(event, data);
 * }
 * ```
 */
export function createClient<Routes>(
  baseUrl: string | URL,
  options: ClientOptions = {},
): Client<EndpointsOf<Routes>> {
  const requests = new Requests(String(baseUrl).replace(/\/+$/, ''), options);
  const call =
    (method: string) =>
    (path: string, options?: SendOptions): Promise<unknown> =>
      requests.send(method, path, options);
  const calls = {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
    events: (path: string, options?: EventsOptions & SendOptions): unknown =>
      requests.events(path, options),
    connect: (path: string, options?: ConnectOptions): unknown =>
      requests.connect(path, options),
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each call sends what its path's route accepts; the types are only checked at the call site.
  return calls as Client<EndpointsOf<Routes>>;
}

class Requests {
  constructor(
    private readonly base: string,
    private readonly options: ClientOptions,
  ) {}

  async send(
    method: string,
    path: string,
    call: SendOptions = {},
  ): Promise<unknown> {
    const request = await this.prepare(method, path, call);
    return readBody(await this.exchange(request));
  }

  events(
    path: string,
    call: EventsOptions & SendOptions = {},
  ): ReturnType<typeof clientEvents> {
    return clientEvents(async (headers) => {
      const request = await this.prepare('GET', path, call);
      for (const [name, value] of Object.entries(headers)) {
        request.headers.set(name, value);
      }
      return () => this.exchange(request);
    }, call);
  }

  connect(path: string, call: ConnectOptions = {}): ClientSocket<unknown> {
    const { webSocket = openWebSocket } = this.options;
    const url = socketUrl(this.urlOf(path, call));
    const dial = (): WebSocket => webSocket(url, [...(call.protocols ?? [])]);
    return new ClientSocket(dial, call);
  }

  private urlOf(path: string, call: SendOptions): string {
    return `${this.base}${fillPath(path, call.params ?? {})}${search(call.query)}`;
  }

  private async prepare(
    method: string,
    path: string,
    call: SendOptions,
  ): Promise<Request> {
    return new Request(this.urlOf(path, call), {
      method,
      headers: await headersFor(this.options.headers, call),
      body: encodeBody(call.body),
      signal: call.signal,
    });
  }

  private async exchange(request: Request): Promise<Response> {
    const response = await (this.options.fetch ?? fetch)(request);
    if (!response.ok) {
      throw new HttpClientError(request, response, await readBody(response));
    }
    return response;
  }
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

function openWebSocket(url: string, protocols: string[]): WebSocket {
  return new WebSocket(url, protocols);
}

async function readBody(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (text === '') {
    return undefined;
  }
  return /[/+]json\b/.test(type) ? JSON.parse(text) : text;
}
