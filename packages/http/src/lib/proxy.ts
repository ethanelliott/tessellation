import { inject, settings, traceHeaders, Tracer } from '@tessellation/core';

import { badGateway, badRequest, gatewayTimeout } from './errors.js';
import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';
import { routes, type RouteTree } from './routes.js';
import { isEventStream, StreamBody } from './streaming.js';
import { upload, Upload } from './upload.js';

const REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'if-unmodified-since',
  'last-event-id',
  'range',
];

const RESPONSE_HEADERS = [
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-language',
  'content-range',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'location',
  'retry-after',
  'vary',
  'www-authenticate',
  'x-accel-buffering',
];

const WITHOUT_BODY = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS']);

export interface ForwardOptions {
  /**
   * What the upstream is called, for the answer when it fails and for traces:
   * with `weather`, "The weather service could not be reached."
   */
  name?: string;
  /**
   * The method of the upstream request. Defaults to that of the request. With
   * `GET`, the body isn't passed on.
   */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Request headers passed on, besides `accept`, `authorization`, `content-type`, the conditional and range headers, and `last-event-id`. */
  requestHeaders?: readonly string[];
  /** Response headers passed back, besides the content, caching, range, `location`, `retry-after` and `www-authenticate` headers. */
  responseHeaders?: readonly string[];
  /** Pass the `cookie` header on and `set-cookie` back. Defaults to false. */
  cookies?: boolean;
  /** Headers set on the upstream request, such as a service's own credentials. */
  headers?: Record<string, string>;
  /**
   * How long to wait for the upstream's response headers; then 504. Defaults
   * to 30s. The body may take longer. The `requestTimeout` of the route has to
   * be longer, or it ends the request first.
   */
  timeout?: settings.Duration;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** What `forward()` needs from the handler's context. */
export interface ForwardContext {
  readonly request: HttpRequest;
  readonly signal: AbortSignal;
  readonly body?: unknown;
}

/**
 * Sends the request on to `url` and streams back the answer, server-sent
 * events included. Only listed headers cross in either direction; the
 * upstream request is aborted when the client goes away. A redirect is passed
 * back to the client, not followed. Rejects with a 502
 * if the upstream cannot be reached, or a 504 if it does not answer in time.
 *
 * ```ts
 * r.get('/weather', {
 *   handler: (context) => forward(context, 'http://weather:3000/today'),
 * });
 * ```
 */
export async function forward(
  context: ForwardContext,
  url: string | URL,
  options: ForwardOptions = {},
): Promise<Reply<StreamBody | undefined>> {
  const tracer = inject(Tracer);
  const { request } = context;
  const target = new URL(url);
  const method = options.method ?? request.method;
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers: upstreamHeaders(request, options),
    body: await requestBody(context, method),
    duplex: 'half',
  };
  const response = await tracer.span(
    ['proxy', method, options.name].filter(Boolean).join(' '),
    async (span) => {
      span.setAttribute('http.request.method', method);
      span.setAttribute('url.full', `${target.origin}${target.pathname}`);
      const traced = new Headers(init.headers);
      for (const [name, value] of Object.entries(traceHeaders())) {
        traced.set(name, value);
      }
      const answer = await send(
        { target, init: { ...init, headers: traced }, signal: context.signal },
        options,
      );
      span.setAttribute('http.response.status_code', answer.status);
      return answer;
    },
    { kind: 'client' },
  );
  return reply(response, request, options);
}

interface Outgoing {
  readonly target: URL;
  readonly init: RequestInit;
  readonly signal: AbortSignal;
}

async function send(
  { target, init, signal }: Outgoing,
  options: ForwardOptions,
): Promise<Response> {
  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort(signal.reason);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  const timeout = settings.toMilliseconds(
    options.timeout ?? '30s',
    'proxy() timeout',
  );
  const upstream =
    options.name === undefined ? 'The upstream' : `The ${options.name} service`;
  const timedOut = new DOMException('The upstream timed out.', 'TimeoutError');
  const timer = setTimeout(() => {
    controller.abort(timedOut);
  }, timeout);
  try {
    return await (options.fetch ?? fetch)(target, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (error) {
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) {
      throw error;
    }
    if (controller.signal.reason === timedOut) {
      throw gatewayTimeout(`${upstream} did not answer within ${timeout}ms.`, {
        cause: failure(target, error),
        code: 'upstream_timeout',
      });
    }
    throw badGateway(`${upstream} could not be reached.`, {
      cause: failure(target, error),
      code: 'upstream_unreachable',
    });
  } finally {
    clearTimeout(timer);
  }
}

function failure({ host }: URL, cause: unknown): Error {
  return new Error(`The request to ${host} failed.`, { cause });
}

function upstreamHeaders(
  request: HttpRequest,
  options: ForwardOptions,
): Headers {
  const headers = new Headers();
  const names = [
    ...REQUEST_HEADERS,
    ...(options.requestHeaders ?? []),
    ...(options.cookies === true ? ['cookie'] : []),
  ];
  for (const name of names) {
    const value = request.headers[name.toLowerCase()];
    if (value !== undefined) {
      headers.set(name, value);
    }
  }
  const forwardedFor = request.headers['x-forwarded-for'];
  headers.set(
    'x-forwarded-for',
    forwardedFor === undefined
      ? request.remoteAddress
      : `${forwardedFor}, ${request.remoteAddress}`,
  );
  if (options.method === 'GET') {
    headers.delete('content-type');
  }
  const host = request.headers['host'];
  if (host !== undefined) {
    headers.set('x-forwarded-host', host);
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }
  return headers;
}

async function requestBody(
  { body, request }: ForwardContext,
  method: string,
): Promise<RequestInit['body']> {
  if (method === 'GET') {
    return undefined;
  }
  if (body instanceof Upload) {
    return body.length === 0 ? undefined : ReadableStream.from(body);
  }
  if (WITHOUT_BODY.has(method)) {
    return undefined;
  }
  const bytes = await request.body();
  return bytes.byteLength === 0 ? undefined : bytes;
}

function reply(
  response: Response,
  request: HttpRequest,
  options: ForwardOptions,
): Reply<StreamBody | undefined> {
  const headers: Record<string, string> = {};
  for (const name of [
    ...RESPONSE_HEADERS,
    ...(options.responseHeaders ?? []),
  ]) {
    const value = response.headers.get(name);
    if (value !== null) {
      headers[name.toLowerCase()] = value;
    }
  }
  const { body } = response;
  const cookies =
    options.cookies === true ? response.headers.getSetCookie() : [];
  if (body !== null && request.method === 'HEAD') {
    void body.cancel();
  }
  return new Reply<StreamBody | undefined>(
    response.status,
    body === null || request.method === 'HEAD'
      ? undefined
      : new StreamBody(
          () => chunks(body),
          isEventStream(response.headers.get('content-type') ?? ''),
          () => body.cancel(),
        ),
    { headers, cookies },
  );
}

async function* chunks(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let open = true;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        open = false;
        return;
      }
      yield value;
    }
  } catch (error) {
    open = false;
    throw error;
  } finally {
    if (open) {
      await reader.cancel();
    }
  }
}

export interface ProxyOptions extends Omit<ForwardOptions, 'method'> {
  /**
   * The upstream's base URL; the rest of the path and the query are appended.
   * A function runs for each request, in the injection context, such as to
   * read the URL from the settings.
   */
  target: string | (() => string);
  /** The largest request body passed on, such as `"50mb"`. Defaults to the `bodyLimit` of the group it is in, or `http.bodyLimit`. */
  bodyLimit?: settings.Size;
}

/**
 * Forwards every request under `path` to `target`, keeping the rest of the
 * path and the query: with `proxy('/weight', { target: 'http://weight:3000' })`,
 * `/weight/measurements?days=7` goes to `http://weight:3000/measurements?days=7`.
 * Request bodies are streamed. Routes left out of the OpenAPI document;
 * put middleware such as authentication on an enclosing group.
 *
 * ```ts
 * proxy('/weather', {
 *   name: 'weather',
 *   target: () => inject(ServicesConfig).weather,
 * })
 * ```
 */
export function proxy(path: string, options: ProxyOptions): RouteTree {
  const base = baseOf(path, options.target);
  const body = upload({ limit: options.bodyLimit });
  const handler = (
    context: ForwardContext & { readonly params: { readonly rest: string } },
  ): Promise<Reply<StreamBody | undefined>> =>
    forward(
      context,
      upstreamUrl(base(), context.request, context.params.rest),
      options,
    );
  return routes(path, { hidden: true }, (r) => [
    r.get('/*rest', { handler }),
    r.delete('/*rest', { handler }),
    r.post('/*rest', { body, handler }),
    r.put('/*rest', { body, handler }),
    r.patch('/*rest', { body, handler }),
  ]);
}

function baseOf(path: string, target: ProxyOptions['target']): () => URL {
  if (typeof target === 'function') {
    return () => baseUrl(path, target());
  }
  const base = baseUrl(path, target);
  return () => base;
}

function baseUrl(path: string, target: string): URL {
  const url = URL.parse(target);
  if (url === null || !/^https?:$/.test(url.protocol)) {
    throw new TypeError(
      `The target of proxy('${path}') has to be an HTTP URL, such as http://weather:3000.`,
    );
  }
  return url;
}

function upstreamUrl(base: URL, request: HttpRequest, rest: string): URL {
  if (
    rest.split(/[/\\]/).some((segment) => segment === '.' || segment === '..')
  ) {
    throw outsideTarget();
  }
  const target = new URL(base);
  const prefix = target.pathname.endsWith('/')
    ? target.pathname
    : `${target.pathname}/`;
  target.pathname = prefix + rawSuffix(request.path, rest);
  if (!target.pathname.startsWith(prefix)) {
    throw outsideTarget();
  }
  target.search = request.queryString;
  return target;
}

function outsideTarget(): Error {
  return badRequest('The path may not leave the proxied location.', {
    code: 'invalid_proxy_path',
  });
}

function rawSuffix(path: string, decoded: string): string {
  const ending = path.endsWith('/') ? '/' : '';
  const segments = path.slice(0, path.length - ending.length).split('/');
  let left = decoded.length;
  for (let index = segments.length - 1; index > 0; index -= 1) {
    left -= decodeURIComponent(segments[index]).length;
    if (left === 0) {
      return segments.slice(index).join('/') + ending;
    }
    left -= 1;
  }
  return decoded.split('/').map(encodeURIComponent).join('/');
}
