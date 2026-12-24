import { STATUS_CODES } from 'node:http';

import type {
  HttpResponse,
  HttpRequest as UwsHttpRequest,
} from 'uWebSockets.js';

import {
  HttpRequest,
  type OutgoingResponse,
  requestState,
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
const NO_BODY = Promise.resolve(EMPTY_BODY);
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
  readonly queryString: string;
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private queue: BodyQueue | undefined;
  private begun = false;

  private readonly response: HttpResponse;
  private native: UwsHttpRequest | undefined;
  private copiedHeaders: Headers | undefined;
  private copiedAddress: string | undefined;

  constructor(
    request: UwsHttpRequest,
    private readonly sink: UwsSink,
  ) {
    super();
    const { response } = sink;
    this.response = response;
    this.native = request;
    this.method = request.getCaseSensitiveMethod();
    this.path = request.getUrl();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- typed as a string, but undefined without a query string.
    this.queryString = request.getQuery() ?? '';
  }

  get headers(): Headers {
    return this.copyHeaders();
  }

  get remoteAddress(): string {
    return this.copyAddress();
  }

  protected override lacksHeader(name: string): boolean {
    return this.copiedHeaders === undefined
      ? this.stillNative().getHeader(name) === ''
      : super.lacksHeader(name);
  }

  begin(): void {
    if (this.begun) {
      return;
    }
    this.begun = true;
    if (this.queue === undefined) {
      this.bodyPromise ??= this.collect(this.sink, this.bodyLimit);
    }
  }

  copy(): void {
    this.copyHeaders();
    this.copyAddress();
  }

  private copyHeaders(): Headers {
    this.copiedHeaders ??= readHeaders(this.stillNative());
    return this.copiedHeaders;
  }

  private copyAddress(): string {
    if (this.copiedAddress === undefined) {
      this.stillNative();
      this.copiedAddress = textDecoder.decode(
        this.response.getRemoteAddressAsText(),
      );
    }
    return this.copiedAddress;
  }

  answering(): void {
    if (this.native !== undefined) {
      this.begin();
      if (requestState(this).kept) {
        this.copy();
      }
    }
  }

  returned(): void {
    if (this.sink.open) {
      this.begin();
      this.copy();
    }
    this.native = undefined;
  }

  private stillNative(): UwsHttpRequest {
    if (this.native === undefined) {
      throw new Error(
        'The request was already answered. Read `request` from the handler context before the handler returns.',
      );
    }
    return this.native;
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

  override stream(): AsyncIterable<Uint8Array> {
    if (this.begun || this.bodyPromise !== undefined) {
      return super.stream();
    }
    const { response, sink, bodyLimit: limit } = this;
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
    if (
      this.lacksHeader('content-length') &&
      this.lacksHeader('transfer-encoding')
    ) {
      return NO_BODY;
    }
    const declared = declaredLength(this.headers);
    if (!expectsBody(this.headers, declared)) {
      return NO_BODY;
    }
    if (declared > limit) {
      this.closeConnection = true;
      return rejected(bodyTooLarge(limit));
    }

    const body = new Promise<Uint8Array>((resolve, reject) => {
      sink.onAbort(() => reject(clientDisconnected()));
      this.response.collectBody(limit, (bytes) => {
        if (bytes === null) {
          this.closeConnection = true;
          reject(bodyTooLarge(limit));
        } else {
          resolve(new Uint8Array(bytes.slice(0)));
        }
      });
    });
    return handled(body);
  }
}

type Headers = Readonly<Record<string, string | undefined>>;

function readHeaders(request: UwsHttpRequest): Headers {
  const headers: Record<string, string | undefined> = {};
  request.forEach((name, value) => {
    const existing = headers[name];
    headers[name] = existing === undefined ? value : `${existing}, ${value}`;
  });
  return headers;
}

function declaredLength(headers: Headers): number {
  const length = headers['content-length'];
  return length === undefined ? 0 : Number(length);
}

function expectsBody(headers: Headers, declared: number): boolean {
  return headers['transfer-encoding'] !== undefined || declared > 0;
}

function rejected(error: Error): Promise<never> {
  return handled(Promise.reject(error));
}

function handled<T>(promise: Promise<T>): Promise<T> {
  // eslint-disable-next-line tessellation/require-error-cause -- marks the rejection handled; callers still receive it.
  promise.catch(() => undefined);
  return promise;
}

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
    this.request.answering();
    this.request.resumeReading();
    let close = this.request.closeConnection;
    this.ended = true;

    response.cork(() => {
      close = this.writeHead({ status, headers, cookies }) || close;
      if (body === undefined) {
        if (status === 204 || status === 304) {
          this.endWithoutLength(close);
        } else if (head && Object.hasOwn(headers, 'content-length')) {
          response.endWithoutBody(Number(headers['content-length']), close);
        } else if (head) {
          this.endWithoutLength(close);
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

  private endWithoutLength(close: boolean): void {
    if (close) {
      this.response.writeHeader('connection', 'close');
    }
    this.response.endWithoutBody();
  }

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
    this.request.answering();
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

interface Backpressure {
  waiting: (() => void) | undefined;
}

export function exchange(
  request: UwsHttpRequest,
  response: HttpResponse,
): UwsSink {
  const sink = new UwsSink(response);
  sink.request = new UwsRequest(request, sink);
  return sink;
}
