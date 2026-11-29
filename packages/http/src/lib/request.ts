import type { ProvidedIn } from '@tessellation/core';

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
   * The request body. Rejects with a 413 `HttpError` when it exceeds the
   * configured body limit. Can be called more than once.
   */
  abstract body(): Promise<Uint8Array>;

  /** A header by case-insensitive name. */
  header(name: string): string | undefined {
    return this.headers[name.toLowerCase()];
  }
}

/** Where a transport writes the response for one request. */
export interface ResponseSink {
  /** True once the client has disconnected; sending is then a no-op. */
  readonly aborted: boolean;
  /**
   * Sends the whole response. For HEAD requests (`head`), headers are sent
   * with the body's length but without the body.
   */
  send(
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | undefined,
    head: boolean,
  ): void;
}
