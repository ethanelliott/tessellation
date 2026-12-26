import { HttpError } from '../errors.js';
import type { HttpRequest, ResponseSink } from '../request.js';
import type { Certificate, CertificateFiles } from './certificate.js';

export type RequestHandler = (request: HttpRequest, sink: ResponseSink) => void;

export interface TransportTls {
  readonly certificate: Certificate;
  readonly files: CertificateFiles;
  /** Offer HTTP/2 (node only). */
  readonly http2: boolean;
}

export interface TransportOptions {
  port: number;
  /** Serves HTTPS instead of HTTP. */
  tls?: TransportTls | undefined;
  /** Interface to bind; all interfaces when undefined. */
  host: string | undefined;
  /** How long idle keep-alive connections stay open, in milliseconds (node only). */
  keepAliveTimeout: number;
  /** How long a client may take to send request headers, in milliseconds (node only). */
  headersTimeout: number;
  /** How long a client may take to send a whole request, in milliseconds; 0 disables it (node only). */
  receiveTimeout: number;
  /** How long a client may stop reading a response, in milliseconds; 0 disables it (node only). */
  sendTimeout: number;
  websocket: {
    /** Largest accepted message, in bytes. */
    maxPayload: number;
    maxBackpressure: number;
    /** Close connections silent for this many milliseconds; 0 disables. */
    idleTimeout: number;
  };
}

export interface ListeningServer {
  /** The bound port (useful when listening on port 0). */
  readonly port: number;
  /** Uses another certificate for new connections, where the transport can. */
  readonly replaceCertificate?: (certificate: Certificate) => void;
  /** Stops accepting connections and closes idle keep-alive connections. */
  stopAccepting: () => void;
  /** Closes every remaining connection. */
  close: () => Promise<void>;
}

/** Turns network traffic into `HttpRequest`s and writes `ResponseSink` replies. */
export interface Transport {
  readonly name: string;
  listen: (
    options: TransportOptions,
    handler: RequestHandler,
  ) => Promise<ListeningServer>;
}

export const EMPTY_BODY = new Uint8Array(0);

export function bodyTooLarge(limit: number): HttpError {
  return new HttpError(
    413,
    `The request body exceeds the limit of ${limit} bytes.`,
    { code: 'body_too_large' },
  );
}

export function clientDisconnected(): HttpError {
  return new HttpError(400, 'The client disconnected.', {
    code: 'client_disconnected',
  });
}

export interface FlowControl {
  pause: () => void;
  resume: () => void;
}

export class BodyQueue implements AsyncIterable<Uint8Array> {
  private readonly chunks: Uint8Array[] = [];
  private queued = 0;
  private received = 0;
  private paused = false;
  private failure: Error | undefined;
  private wake: (() => void) | undefined;
  private reading = false;
  complete = false;

  constructor(
    private readonly limit: number,
    private readonly flow: FlowControl,
    private readonly highWaterMark = 1024 * 1024,
  ) {}

  get failed(): boolean {
    return this.failure !== undefined;
  }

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

  end(): void {
    if (this.failure === undefined && !this.complete) {
      this.complete = true;
      this.notify();
    }
  }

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
