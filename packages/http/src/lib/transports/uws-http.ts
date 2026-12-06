import { STATUS_CODES } from 'node:http';

import type {
  HttpResponse,
  HttpRequest as UwsHttpRequest,
} from 'uWebSockets.js';

import {
  HttpRequest,
  type OutgoingResponse,
  type ResponseSink,
  type ResponseStream,
} from '../request.js';
import type { WebSocketSession } from '../websocket.js';
import {
  BodyQueue,
  bodyTooLarge,
  clientDisconnected,
  EMPTY_BODY,
} from './transport.js';

export const textDecoder = new TextDecoder();
const statusLines = new Map<number, string>();

function statusLine(status: number): string {
  let line = statusLines.get(status);
  if (line === undefined) {
    line = `${status} ${STATUS_CODES[status] ?? 'Unknown'}`;
    statusLines.set(status, line);
  }
  return line;
}

export class UwsRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Record<string, string | undefined> = {};
  readonly remoteAddress: string;
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private queue: BodyQueue | undefined;
  private begun = false;

  private readonly response: HttpResponse;

  constructor(
    request: UwsHttpRequest,
    private readonly sink: UwsSink,
    private readonly bodyLimit: number,
  ) {
    super();
    const { response } = sink;
    this.response = response;
    this.method = request.getCaseSensitiveMethod();
    this.path = request.getUrl();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- typed as a string, but undefined without a query string.
    this.query = request.getQuery() ?? '';
    request.forEach((name, value) => {
      const existing = this.headers[name];
      this.headers[name] =
        existing === undefined ? value : `${existing}, ${value}`;
    });
    this.remoteAddress = textDecoder.decode(response.getRemoteAddressAsText());
  }

  begin(): void {
    this.begun = true;
    if (this.queue === undefined) {
      this.bodyPromise ??= this.collect(this.sink, this.bodyLimit);
    }
  }

  body(): Promise<Uint8Array> {
    if (this.queue !== undefined) {
      return rejected(
        new Error('This request body is streamed: read it from the upload.'),
      );
    }
    this.bodyPromise ??= this.collect(this.sink, this.bodyLimit);
    return this.bodyPromise;
  }

  override stream(limit: number): AsyncIterable<Uint8Array> {
    if (this.begun || this.bodyPromise !== undefined) {
      return super.stream(limit);
    }
    const { response, sink } = this;
    const queue = new BodyQueue(limit, {
      pause: () => {
        if (sink.open) {
          response.pause();
        }
      },
      resume: () => {
        if (sink.open) {
          response.resume();
        }
      },
    });
    this.queue = queue;

    const declared = declaredLength(this.headers);
    if (!expectsBody(this.headers, declared)) {
      queue.end();
      return queue;
    }
    this.closeConnection = true;
    if (declared > limit) {
      queue.fail(bodyTooLarge(limit));
      return queue;
    }
    sink.onAbort(() => queue.fail(clientDisconnected()));
    response.onData((chunk, isLast) => {
      queue.push(new Uint8Array(chunk.slice(0)));
      if (isLast) {
        if (!queue.failed) {
          this.closeConnection = false;
        }
        queue.end();
      }
    });
    return queue;
  }

  resumeReading(): void {
    if (this.sink.open && this.queue !== undefined && !this.queue.complete) {
      this.response.resume();
    }
  }

  private collect(sink: UwsSink, limit: number): Promise<Uint8Array> {
    const declared = declaredLength(this.headers);
    if (!expectsBody(this.headers, declared)) {
      return Promise.resolve(EMPTY_BODY);
    }
    if (declared > limit) {
      this.closeConnection = true;
      return rejected(bodyTooLarge(limit));
    }

    return new Promise((resolve, reject) => {
      sink.onAbort(() => reject(clientDisconnected()));
      this.response.collectBody(limit, (body) => {
        if (body === null) {
          this.closeConnection = true;
          reject(bodyTooLarge(limit));
        } else {
          resolve(new Uint8Array(body.slice(0)));
        }
      });
    });
  }
}

type Headers = Readonly<Record<string, string | undefined>>;

/** The content-length, 0 if absent, NaN if not a number. */
function declaredLength(headers: Headers): number {
  const length = headers['content-length'];
  return length === undefined ? 0 : Number(length);
}

/** Whether a body follows: chunked, or a positive content-length. */
function expectsBody(headers: Headers, declared: number): boolean {
  return headers['transfer-encoding'] !== undefined || declared > 0;
}

function rejected(error: Error): Promise<never> {
  const promise = Promise.reject(error);
  // eslint-disable-next-line tessellation/require-error-cause -- marks the rejection handled; callers still receive it.
  promise.catch(() => undefined);
  return promise;
}

/** The response side of a uWS request, which the engine writes to. */
export class UwsSink implements ResponseSink {
  aborted = false;
  ended = false;
  upgrade?: (session: WebSocketSession) => void;
  request!: UwsRequest;
  private abortHandlers: (() => void)[] | undefined;

  constructor(readonly response: HttpResponse) {
    response.onAborted(() => {
      this.aborted = true;
      for (const handler of this.abortHandlers ?? []) {
        handler();
      }
    });
  }

  onAbort(handler: () => void): void {
    (this.abortHandlers ??= []).push(handler);
  }

  get open(): boolean {
    return !this.aborted && !this.ended;
  }

  send({ status, headers, body, head, cookies = [] }: OutgoingResponse): void {
    if (this.aborted) {
      return;
    }

    const { response } = this;
    this.request.resumeReading();
    let close = this.request.closeConnection;
    this.ended = true;

    response.cork(() => {
      close = this.writeHead({ status, headers, cookies }) || close;
      if (body === undefined) {
        if (status === 204 || status === 304) {
          response.endWithoutBody(undefined, close);
        } else {
          response.end(undefined, close);
        }
      } else if (head) {
        const length =
          typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
        response.endWithoutBody(length, close);
      } else {
        response.end(body, close);
      }
    });
  }

  /** Writes the status line, headers and cookies. Returns whether the headers ask to close. */
  private writeHead({
    status,
    headers,
    cookies,
  }: Omit<OutgoingResponse, 'body' | 'head'>): boolean {
    const { response } = this;
    let close = false;
    response.writeStatus(statusLine(status));
    for (const name in headers) {
      if (name === 'connection') {
        close ||= headers[name] === 'close';
      } else if (name !== 'content-length') {
        response.writeHeader(name, headers[name]);
      }
    }
    for (const cookie of cookies ?? []) {
      response.writeHeader('set-cookie', cookie);
    }
    return close;
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    this.request.resumeReading();
    const pressure: Backpressure = { waiting: undefined };
    let close = this.request.closeConnection;
    if (!this.aborted) {
      close = this.startStream({ status, headers, cookies }, pressure) || close;
    }
    return {
      write: (chunk) => this.writeChunk(chunk, pressure),
      end: () => {
        if (this.open) {
          this.ended = true;
          const closing = close || this.request.closeConnection;
          this.response.cork(() => this.response.end(undefined, closing));
        }
      },
      destroy: () => {
        if (this.open) {
          this.ended = true;
          this.response.close();
        }
      },
    };
  }

  /** Writes the head, and wakes a waiting writer when the socket drains. Returns whether to close. */
  private startStream(
    head: Omit<OutgoingResponse, 'body' | 'head'>,
    pressure: Backpressure,
  ): boolean {
    const { response } = this;
    const release = (): void => {
      const resolve = pressure.waiting;
      pressure.waiting = undefined;
      resolve?.();
    };
    const written = { close: false };
    response.cork(() => {
      written.close = this.writeHead(head);
    });
    response.onWritable(() => {
      release();
      return true;
    });
    this.onAbort(release);
    return written.close;
  }

  /** Writes a chunk. Returns a promise when the socket is backed up. */
  private writeChunk(
    chunk: string | Uint8Array,
    pressure: Backpressure,
  ): Promise<void> | undefined {
    if (this.aborted) {
      return undefined;
    }
    const { response } = this;
    const written = { drained: true };
    response.cork(() => {
      written.drained = response.write(chunk);
    });
    if (written.drained) {
      return undefined;
    }
    return new Promise<void>((resolve) => {
      pressure.waiting = resolve;
    });
  }
}

/** A writer waiting for the socket to drain. */
interface Backpressure {
  waiting: (() => void) | undefined;
}

/** The sink and request for a request uWS hands over. */
export function exchange(
  request: UwsHttpRequest,
  response: HttpResponse,
  bodyLimit: number,
): UwsSink {
  const sink = new UwsSink(response);
  sink.request = new UwsRequest(request, sink, bodyLimit);
  return sink;
}
