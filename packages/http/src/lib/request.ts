import type { ProvidedIn } from '@tessellation/core';

import { parseCookies } from './cookies.js';
import { HttpError } from './errors.js';
import type { WebSocketSession } from './websocket.js';

/**
 * An incoming request, independent of the transport serving it. Inject it in
 * request-scoped providers; handlers and middleware receive it in their
 * context.
 */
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

  /**
   * The request id (from the `x-request-id` header when valid, otherwise
   * generated). Undefined when request ids are disabled.
   */
  id: string | undefined;

  /** Proxies in front of the server whose `x-forwarded-for` entries are trusted. Set by the server. */
  trustedProxies = 0;

  /** Set by the engine once a response has been handed to the transport. */
  responded = false;

  /**
   * The client's address. With `http.trustProxy` set to the number of proxies
   * in front of the server, it is read from `x-forwarded-for`; otherwise it
   * is the connection's address.
   */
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

  /**
   * The request body. Rejects with a 413 `HttpError` when it exceeds the
   * configured body limit. Can be called more than once.
   */
  abstract body(): Promise<Uint8Array>;

  /**
   * The request body as it arrives, for routes that stream it (`upload()`),
   * failing with a 413 `HttpError` past `limit` bytes. The engine calls it
   * at most once, synchronously when the request comes in, and reads it
   * later. Reading from the connection pauses while the reader falls
   * behind.
   *
   * Transports should override it: this default reads the whole body first,
   * within the transport's own limit.
   */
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

  /** Cookies from the `cookie` header, percent-decoded. Parsed on first use. */
  get cookies(): Readonly<Record<string, string>> {
    this.parsedCookies ??= parseCookies(this.headers['cookie']);
    return this.parsedCookies;
  }

  /** A cookie's value, or undefined. */
  cookie(name: string): string | undefined {
    return this.cookies[name];
  }
}

/** Where a transport writes the response for one request. */
export interface ResponseSink {
  /** True once the client has disconnected; sending is then a no-op. */
  readonly aborted: boolean;
  /** Calls `handler` if the client disconnects before the response is sent. */
  onAbort(handler: () => void): void;
  /** Completes a WebSocket handshake; present only for upgrade requests. */
  upgrade?(session: WebSocketSession): void;
  /**
   * Sends the whole response. For HEAD requests (`head`), headers are sent
   * with the body's length but without the body.
   */
  send(
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | undefined,
    head: boolean,
    /** `Set-Cookie` values, each sent as its own header. */
    cookies?: readonly string[],
  ): void;
  /**
   * Sends the status and headers now, and returns a stream for the body,
   * sent with chunked transfer encoding. Optional: without it, streamed
   * replies are collected and sent whole.
   */
  stream?(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies?: readonly string[],
  ): ResponseStream;
}

/** The body of a response being streamed. */
export interface ResponseStream {
  /**
   * Writes a chunk. Returns a promise when the client is not keeping up,
   * which resolves once more can be written (or the client is gone).
   */
  write(chunk: string | Uint8Array): Promise<void> | undefined;
  /** Ends the response normally. */
  end(): void;
  /**
   * Closes the connection without ending the response, so the client sees
   * it as incomplete. For a body that failed part-way.
   */
  destroy(): void;
}
