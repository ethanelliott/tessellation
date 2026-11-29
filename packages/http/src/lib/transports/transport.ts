import type { HttpRequest, ResponseSink } from '../request.js';

export type RequestHandler = (request: HttpRequest, sink: ResponseSink) => void;

export interface TransportOptions {
  port: number;
  /** Interface to bind; all interfaces when undefined. */
  host: string | undefined;
  /** Maximum request body size in bytes. */
  bodyLimit: number;
}

export interface ListeningServer {
  /** The bound port (useful when listening on port 0). */
  readonly port: number;
  /** Stops accepting connections and closes idle keep-alive connections. */
  stopAccepting(): void;
  /** Closes every remaining connection. */
  close(): Promise<void>;
}

/** Turns network traffic into `HttpRequest`s and writes `ResponseSink` replies. */
export interface Transport {
  readonly name: string;
  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer>;
}

export const EMPTY_BODY = new Uint8Array(0);
