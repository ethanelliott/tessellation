import { parseCookies } from './cookies.js';
import { HttpError } from './errors.js';
import type { WebSocketSession } from './websocket.js';

interface RequestState {
  id: string | undefined;
  apiVersion: string | undefined;
  trustedProxies: number;
  responded: boolean;
  bodyLimit: number;
  kept: boolean;
}

const DEFAULT_BODY_LIMIT = 1024 * 1024;

let stateOf: (request: HttpRequest) => RequestState;
let lacksHeader: (request: HttpRequest, name: string) => boolean;

export function requestState(request: HttpRequest): RequestState {
  return stateOf(request);
}

export function keepRequest(request: HttpRequest): HttpRequest {
  stateOf(request).kept = true;
  return request;
}

export function sentHeader(
  request: HttpRequest,
  name: string,
): string | undefined {
  return lacksHeader(request, name) ? undefined : request.headers[name];
}

/** An incoming request. Injectable in request-scoped providers. */
export abstract class HttpRequest {
  /** Upper-case method, such as `GET`. */
  abstract readonly method: string;
  /** Path without the query string, as sent (not decoded). */
  abstract readonly path: string;
  /**
   * The raw query string, without the leading `?`; empty if there is none.
   * A route's parsed and validated query is `context.query`.
   */
  abstract readonly queryString: string;
  /** Headers with lower-case names. */
  abstract readonly headers: Readonly<Record<string, string | undefined>>;
  /** The client's IP address. */
  abstract readonly remoteAddress: string;

  readonly #state: RequestState = {
    id: undefined,
    apiVersion: undefined,
    trustedProxies: 0,
    responded: false,
    bodyLimit: DEFAULT_BODY_LIMIT,
    kept: false,
  };

  static {
    stateOf = (request) => request.#state;
    lacksHeader = (request, name) => request.lacksHeader(name);
  }

  constructor() {
    if (new.target === HttpRequest) {
      throw new Error(
        'HttpRequest can only be injected while handling a request: in a route handler, its middleware, or a provider listed on its route or group.',
      );
    }
  }

  /** The request id, from `x-request-id` or generated. Undefined when disabled. */
  get id(): string | undefined {
    return requestState(this).id;
  }

  /** The API version the request is for, with `provideApiVersions()`. */
  get apiVersion(): string | undefined {
    return requestState(this).apiVersion;
  }

  /** The client's address, from `x-forwarded-for` when `http.trustProxy` is set. */
  get clientIp(): string {
    const { trustedProxies } = requestState(this);
    if (trustedProxies === 0) {
      return this.remoteAddress;
    }
    const chain = (this.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
    chain.push(this.remoteAddress);
    return (
      chain[Math.max(0, chain.length - 1 - trustedProxies)] ??
      this.remoteAddress
    );
  }

  /**
   * The largest body this request may send, in bytes: that of the route's
   * `upload()`, the `bodyLimit` of the route or its group, or
   * `http.bodyLimit`. Transports enforce it in `body()` and
   * `stream()`.
   */
  protected get bodyLimit(): number {
    return requestState(this).bodyLimit;
  }

  /**
   * Whether a header, by its lower-case name, is known to be missing or empty
   * without reading `headers`. For transports that read them only when asked.
   */
  protected lacksHeader(name: string): boolean {
    return this.headers[name] === undefined;
  }

  /** The whole request body. Rejects with a 413 past the body limit. */
  abstract body(): Promise<Uint8Array>;

  /** The request body as it arrives, failing with a 413 past the body limit. */
  stream(): AsyncIterable<Uint8Array> {
    const body = this.body();
    const limit = this.bodyLimit;
    return (async function* () {
      const bytes = await body;
      if (bytes.byteLength > limit) {
        throw new HttpError(
          413,
          `The request body exceeds the limit of ${limit} bytes.`,
          { code: 'body_too_large' },
        );
      }
      if (bytes.byteLength > 0) {
        yield bytes;
      }
    })();
  }

  /** A header by case-insensitive name. */
  header(name: string): string | undefined {
    return this.headers[name.toLowerCase()];
  }

  private parsedCookies: Readonly<Record<string, string>> | undefined;

  /** Cookies from the `cookie` header, percent-decoded. */
  get cookies(): Readonly<Record<string, string>> {
    this.parsedCookies ??= parseCookies(this.headers['cookie']);
    return this.parsedCookies;
  }

  /** A cookie's value, or undefined. */
  cookie(name: string): string | undefined {
    return this.cookies[name];
  }
}

/** A whole response, as a transport sends it. */
export interface OutgoingResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array | undefined;
  /**
   * Leave the body out, as for a HEAD request. Without a body, a
   * `content-length` header then gives the length of the one left out.
   */
  readonly head: boolean;
  /** `Set-Cookie` values, each sent as its own header. */
  readonly cookies?: readonly string[];
}

/** Where a transport writes the response for one request. */
export interface ResponseSink {
  /** True once the client has disconnected; sending is then a no-op. */
  readonly aborted: boolean;
  /** Calls `handler` if the client disconnects before the response is sent. */
  onAbort: (handler: () => void) => void;
  /** Completes a WebSocket handshake; present only for upgrade requests. */
  upgrade?: (session: WebSocketSession) => void;
  /** Sends the whole response; without the body when `head` is set. */
  send: (response: OutgoingResponse) => void;
  /** Sends the status and headers, and returns a stream for the body. */
  stream?: (
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies?: readonly string[],
  ) => ResponseStream;
}

/** The body of a response being streamed. */
export interface ResponseStream {
  /** Writes a chunk. Returns a promise to wait on when the client falls behind. */
  write: (chunk: string | Uint8Array) => Promise<void> | undefined;
  /** Ends the response normally. */
  end: () => void;
  /** Closes the connection, leaving the response incomplete. */
  destroy: () => void;
}
