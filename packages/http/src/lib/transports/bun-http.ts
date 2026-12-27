import { HttpError } from '../errors.js';
import { INTERRUPTED, Interruptible } from '../interruptible.js';
import {
  HttpRequest,
  type OutgoingResponse,
  requestState,
  type ResponseSink,
  type ResponseStream,
} from '../request.js';
import type { WebSocketSession } from '../websocket.js';
import type { BunServer } from './bun-server.js';
import { bodyTooLarge, clientDisconnected, EMPTY_BODY } from './transport.js';

const STREAM_BUFFER = 64 * 1024;
const encoder = new TextEncoder();

export interface BunLimits {
  readonly idleSeconds: number;
  readonly sendSeconds: number;
  readonly receiveTimeout: number;
}

type Headers = Readonly<Record<string, string | undefined>>;

export class BunRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly queryString: string;
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private streamed = false;
  private copiedHeaders: Headers | undefined;
  private copiedAddress: string | undefined;

  constructor(
    private readonly raw: Request,
    private readonly server: BunServer,
    private readonly receiveTimeout: number,
  ) {
    super();
    const { url } = raw;
    const pathStart = url.startsWith('/')
      ? 0
      : url.indexOf('/', url.indexOf('://') + 3);
    const queryStart = url.indexOf('?', pathStart);
    this.method = raw.method;
    this.path = url.slice(
      pathStart,
      queryStart === -1 ? undefined : queryStart,
    );
    this.queryString = queryStart === -1 ? '' : url.slice(queryStart + 1);
  }

  get headers(): Headers {
    return this.copyHeaders();
  }

  get remoteAddress(): string {
    return this.copyAddress();
  }

  private copyHeaders(): Headers {
    this.copiedHeaders ??= Object.fromEntries(this.raw.headers);
    return this.copiedHeaders;
  }

  private copyAddress(): string {
    this.copiedAddress ??= this.server.requestIP(this.raw)?.address ?? '';
    return this.copiedAddress;
  }

  protected override lacksHeader(name: string): boolean {
    return this.copiedHeaders === undefined
      ? !this.raw.headers.has(name)
      : super.lacksHeader(name);
  }

  answering(): void {
    if (requestState(this).kept) {
      this.copyHeaders();
      this.copyAddress();
    }
  }

  body(): Promise<Uint8Array> {
    if (this.streamed) {
      return Promise.reject(
        new Error('This request body is streamed: read it from the upload.'),
      );
    }
    this.bodyPromise ??= this.readBody();
    return this.bodyPromise;
  }

  override stream(): AsyncIterable<Uint8Array> {
    if (this.bodyPromise !== undefined) {
      return super.stream();
    }
    this.streamed = true;
    this.closeConnection = this.raw.body !== null;
    return this.chunks(this.bodyLimit);
  }

  private async readBody(): Promise<Uint8Array> {
    if (this.raw.body === null) {
      return EMPTY_BODY;
    }
    if (this.lacksHeader('content-length')) {
      return this.collect();
    }
    this.checkDeclaredLength(this.bodyLimit);
    const deadline = new ReceiveDeadline(this.receiveTimeout);
    this.closeConnection = true;
    try {
      const bytes = await deadline.wait(this.raw.arrayBuffer());
      this.closeConnection = false;
      return new Uint8Array(bytes);
    } finally {
      deadline.release();
    }
  }

  private async collect(): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of this.chunks(this.bodyLimit)) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  private checkDeclaredLength(limit: number): void {
    if (Number(this.raw.headers.get('content-length')) > limit) {
      this.closeConnection = true;
      throw bodyTooLarge(limit);
    }
  }

  private async *chunks(limit: number): AsyncGenerator<Uint8Array> {
    const body: ReadableStream<Uint8Array> | null = this.raw.body;
    if (body === null) {
      return;
    }
    this.checkDeclaredLength(limit);
    this.closeConnection = true;
    const reader = body.getReader();
    const deadline = new ReceiveDeadline(this.receiveTimeout);
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await deadline.wait(reader.read());
        if (done) {
          this.closeConnection = false;
          return;
        }
        received += value.byteLength;
        if (received > limit) {
          throw bodyTooLarge(limit);
        }
        yield value;
      }
    } finally {
      deadline.release();
    }
  }
}

class ReceiveDeadline {
  private readonly controller = new AbortController();
  private readonly passed = new Interruptible(this.controller.signal);
  private readonly timer: NodeJS.Timeout | undefined;

  constructor(ms: number) {
    this.timer =
      ms > 0 ? setTimeout(() => this.controller.abort(), ms) : undefined;
  }

  async wait<T>(work: Promise<T>): Promise<T> {
    const result = await this.passed.wait(work).catch((error: unknown) => {
      throw disconnected(error);
    });
    if (result === INTERRUPTED) {
      throw new HttpError(408, 'The request body took too long to arrive.', {
        code: 'receive_timeout',
      });
    }
    return result;
  }

  release(): void {
    clearTimeout(this.timer);
    this.passed.release();
  }
}

function disconnected(cause: unknown): Error {
  const error = clientDisconnected();
  error.cause = cause;
  return error;
}

export class BunSink implements ResponseSink {
  readonly request: BunRequest;
  private response: Response | undefined;
  private pending: PromiseWithResolvers<Response | undefined> | undefined;
  private finished = false;

  constructor(
    private readonly raw: Request,
    private readonly server: BunServer,
    private readonly limits: BunLimits,
  ) {
    this.request = new BunRequest(raw, server, limits.receiveTimeout);
  }

  get aborted(): boolean {
    return (
      !this.finished && this.pending !== undefined && this.raw.signal.aborted
    );
  }

  onAbort(handler: () => void): void {
    this.raw.signal.addEventListener(
      'abort',
      () => {
        if (!this.finished) {
          handler();
        }
      },
      { once: true },
    );
  }

  get upgrade(): ((session: WebSocketSession) => void) | undefined {
    return this.raw.headers.get('upgrade')?.toLowerCase() === 'websocket'
      ? (session) => this.accept(session)
      : undefined;
  }

  returned(): Response | Promise<Response | undefined> {
    if (this.response !== undefined) {
      return this.response;
    }
    this.pending = Promise.withResolvers();
    this.server.timeout(this.raw, 0);
    return this.pending.promise;
  }

  send({ status, headers, body, head, cookies }: OutgoingResponse): void {
    this.request.answering();
    this.finish();
    const init = this.responseInit(status, headers, cookies);
    if (head && body !== undefined) {
      const length =
        typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
      this.respond(
        new Response(null, {
          status,
          headers: [
            ...new Headers(init.headers),
            ['content-length', String(length)],
          ],
        }),
      );
      return;
    }
    this.respond(new Response(body ?? null, init));
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies?: readonly string[],
  ): ResponseStream {
    this.request.answering();
    const body = new StreamedBody();
    this.onAbort(() => body.release());
    this.respond(
      new Response(body.readable, this.responseInit(status, headers, cookies)),
    );
    return {
      write: (chunk) =>
        this.aborted ? undefined : this.limitWait(body.write(chunk)),
      end: () => {
        this.finish();
        body.end();
      },
      destroy: () => {
        this.finished = true;
        body.destroy();
      },
    };
  }

  private limitWait(drained: Promise<void> | undefined): typeof drained {
    if (drained === undefined) {
      return undefined;
    }
    this.server.timeout(this.raw, this.limits.sendSeconds);
    return drained.then(() => {
      if (!this.finished) {
        this.server.timeout(this.raw, 0);
      }
    });
  }

  private accept(session: WebSocketSession): void {
    const { protocol } = session;
    const accepted = this.server.upgrade(this.raw, {
      data: { session, closed: false },
      headers: protocol === '' ? {} : { 'sec-websocket-protocol': protocol },
    });
    this.finished = true;
    if (!accepted) {
      session.abandon();
    }
    this.respond(undefined);
  }

  private finish(): void {
    if (this.pending !== undefined && !this.aborted) {
      this.server.timeout(this.raw, this.limits.idleSeconds);
    }
    this.finished = true;
  }

  private respond(response: Response | undefined): void {
    this.response = response;
    this.pending?.resolve(response);
  }

  private responseInit(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseInit {
    const { closeConnection } = this.request;
    if (cookies.length === 0 && !closeConnection) {
      return { status, headers };
    }
    const all = new Headers(headers);
    for (const cookie of cookies) {
      all.append('set-cookie', cookie);
    }
    if (closeConnection) {
      all.set('connection', 'close');
    }
    return { status, headers: all };
  }
}

class StreamedBody {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private waiting: (() => void) | undefined;
  private open = true;

  readonly readable = new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        this.controller = controller;
      },
      pull: () => this.resume(),
      cancel: () => this.release(),
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_BUFFER }),
  );

  write(chunk: string | Uint8Array): Promise<void> | undefined {
    if (!this.open) {
      return undefined;
    }
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    if (bytes.byteLength > 0) {
      this.controller.enqueue(bytes);
    }
    if ((this.controller.desiredSize ?? 0) > 0) {
      return undefined;
    }
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  end(): void {
    if (this.open) {
      this.release();
      this.controller.close();
    }
  }

  destroy(): void {
    if (this.open) {
      this.release();
      this.controller.error();
    }
  }

  release(): void {
    this.open = false;
    this.resume();
  }

  private resume(): void {
    const resolve = this.waiting;
    this.waiting = undefined;
    resolve?.();
  }
}
