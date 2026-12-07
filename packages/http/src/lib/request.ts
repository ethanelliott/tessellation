import type { ProvidedIn } from '@tessellation/core';

import { parseCookies } from './cookies.js';
import { HttpError } from './errors.js';
import type { WebSocketSession } from './websocket.js';

/** An incoming request. Injectable in request-scoped providers. */
export abstract class HttpRequest {
  static readonly providedIn: ProvidedIn = null;

  /** Upper-case method, such as `GET`. */
  abstract readonly method: string;
  /** Path without the query string, as sent (not decoded). */
  abstract readonly path: string;
  /** Query string without the leading `?`; empty if there is none. */
  abstract readonly query: string;
  /** Headers with lower-case names. */
  abstract readonly headers: Readonly<Record<string, string | undefined>>;
  /** The client's IP address. */
  abstract readonly remoteAddress: string;

  /** The request id, from `x-request-id` or generated. Undefined when disabled. */
  id: string | undefined;

  /** Proxies whose `x-forwarded-for` entries are trusted. */
  trustedProxies = 0;

  /** True once a response has been handed to the transport. */
  responded = false;

  /** The client's address, from `x-forwarded-for` when `http.trustProxy` is set. */
  get clientIp(): string {
    if (this.trustedProxies === 0) {
      return this.remoteAddress;
    }
    const chain = (this.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
    chain.push(this.remoteAddress);
    return (
      chain[Math.max(0, chain.length - 1 - this.trustedProxies)] ??
      this.remoteAddress
    );
  }

  /** The request body. Rejects with a 413 past the body limit. */
  abstract body(): Promise<Uint8Array>;

  /** The request body as it arrives, failing with a 413 past `limit` bytes. */
  stream(limit: number): AsyncIterable<Uint8Array> {
    const body = this.body();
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
