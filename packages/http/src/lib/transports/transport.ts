import { HttpError } from '../errors.js';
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
  /**
   * How long a client may take to send a whole request, body included, in
   * milliseconds; 0 disables it (node only).
   */
  receiveTimeout: number;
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

/** The 413 for a body over `limit` bytes. */
export function bodyTooLarge(limit: number): HttpError {
  return new HttpError(
    413,
    `The request body exceeds the limit of ${limit} bytes.`,
    { code: 'body_too_large' },
  );
}

/** The error a body being read fails with when the client goes away. */
export function clientDisconnected(): HttpError {
  // An HttpError, so it is not logged as a server failure; nobody is left
  // to receive the reply anyway.
  return new HttpError(400, 'The client disconnected.', {
    code: 'client_disconnected',
  });
}

/** Pauses and resumes reading from the connection. */
export interface FlowControl {
  pause(): void;
  resume(): void;
}

/**
 * A request body as it arrives: the transport pushes chunks in, the handler
 * reads them out. Reading from the connection pauses while more than
 * `highWaterMark` bytes wait to be read, so a slow consumer (a disk, a
 * storage service) slows the client down instead of filling memory.
 */
export class BodyQueue implements AsyncIterable<Uint8Array> {
  private readonly chunks: Uint8Array[] = [];
  private queued = 0;
  private received = 0;
  private paused = false;
  private failure: Error | undefined;
  private wake: (() => void) | undefined;
  private reading = false;
  /** True once the whole body has arrived. */
  complete = false;

  constructor(
    private readonly limit: number,
    private readonly flow: FlowControl,
    private readonly highWaterMark = 1024 * 1024,
  ) {}

  /** True once the body has failed (too large, or the client left). */
  get failed(): boolean {
    return this.failure !== undefined;
  }

  /** Adds a chunk. Returns false if the body is over the limit or failed. */
  push(chunk: Uint8Array): boolean {
    if (this.failure !== undefined || this.complete) {
      return false;
    }
    this.received += chunk.byteLength;
    if (this.received > this.limit) {
      this.fail(bodyTooLarge(this.limit));
      return false;
    }
    if (chunk.byteLength > 0) {
      this.chunks.push(chunk);
      this.queued += chunk.byteLength;
      if (!this.paused && this.queued >= this.highWaterMark) {
        this.paused = true;
        this.flow.pause();
      }
      this.notify();
    }
    return true;
  }

  /** Marks the body as complete. */
  end(): void {
    if (this.failure === undefined && !this.complete) {
      this.complete = true;
      this.notify();
    }
  }

  /** Fails the body: the reader gets `error` once it has read what arrived before. */
  fail(error: Error): void {
    if (this.failure === undefined && !this.complete) {
      this.failure = error;
      this.chunks.length = 0;
      this.queued = 0;
      this.notify();
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    if (this.reading) {
      throw new Error('The request body can only be read once.');
    }
    this.reading = true;
    for (;;) {
      const chunk = this.chunks.shift();
      if (chunk !== undefined) {
        this.queued -= chunk.byteLength;
        if (this.paused && this.queued < this.highWaterMark / 2) {
          this.paused = false;
          this.flow.resume();
        }
        yield chunk;
        continue;
      }
      if (this.failure !== undefined) {
        throw this.failure;
      }
      if (this.complete) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}
