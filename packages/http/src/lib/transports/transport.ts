import type { HttpRequest, ResponseSink } from '../request.js';

export type RequestHandler = (request: HttpRequest, sink: ResponseSink) => void;

export interface TransportOptions {
  port: number;
  /** Interface to bind; all interfaces when undefined. */
  host: string | undefined;
  /** Maximum request body size in bytes. */
  bodyLimit: number;
  /** How long idle keep-alive connections stay open, in milliseconds (node only). */
  keepAliveTimeout: number;
  /** How long a client may take to send request headers, in milliseconds (node only). */
  headersTimeout: number;
  websocket: {
    /** Largest accepted message, in bytes. */
    maxPayload: number;
    /**
     * Close connections that send nothing, not even a pong, for this long,
     * in milliseconds. Live clients are pinged so they answer. 0 disables.
     */
    idleTimeout: number;
  };
}

export interface ListeningServer {
  /** The bound port (useful when listening on port 0). */
  readonly port: number;
  /** Stops accepting connections and closes idle keep-alive connections. */
  stopAccepting(): void;
  /** Closes every remaining connection. */
  close(): Promise<void>;
  /** Sends a message to every WebSocket subscribed to `topic`. */
  publish(topic: string, message: string | Uint8Array): void;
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
