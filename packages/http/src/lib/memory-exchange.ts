import type { HttpEngine } from './engine.js';
import type {
  OutgoingResponse,
  ResponseSink,
  ResponseStream,
} from './request.js';
import {
  abortReason,
  setCookies,
  TestRequest,
  type TestRequestInit,
} from './testing.js';

const MAX_UNREAD = 1024 * 1024;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

type Body = Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;

export const startedEngines = new WeakMap<object, HttpEngine>();

export async function fetchInMemory(
  server: object,
  init: TestRequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const engine = startedEngines.get(server);
  if (engine === undefined) {
    throw new Error('The HTTP server has not started.');
  }
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const sink = new MemorySink(resolve);
    signal?.addEventListener(
      'abort',
      () => {
        const reason = abortReason(signal);
        reject(reason);
        sink.leave(reason);
      },
      { once: true },
    );
    engine.handle(new TestRequest(init), sink);
  });
}

class MemorySink implements ResponseSink {
  aborted = false;
  private isFinished = false;
  private readonly abortHandlers: (() => void)[] = [];
  private body: UnreadBody | undefined;

  constructor(private readonly answer: (response: Response) => void) {}

  onAbort(handler: () => void): void {
    this.abortHandlers.push(handler);
  }

  leave(reason: unknown): void {
    this.body?.fail(reason);
    if (this.aborted || this.isFinished) {
      return;
    }
    this.aborted = true;
    for (const handler of this.abortHandlers) {
      handler();
    }
  }

  send({ status, headers, body, head, cookies }: OutgoingResponse): void {
    this.isFinished = true;
    const bytes = new Uint8Array(Buffer.from(head ? '' : (body ?? '')));
    this.answer(responseOf(bytes, { status, headers, cookies }));
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies?: readonly string[],
  ): ResponseStream {
    const body = new UnreadBody((reason) => this.leave(reason));
    this.body = body;
    this.answer(responseOf(body.readable, { status, headers, cookies }));
    return {
      write: (chunk) => (this.aborted ? undefined : body.write(chunk)),
      end: () => {
        this.isFinished = true;
        body.end();
      },
      destroy: () => {
        this.isFinished = true;
        body.fail(new TypeError('The response ended before it was complete.'));
      },
    };
  }
}

class UnreadBody {
  readonly readable: ReadableStream<Uint8Array>;
  private controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  private room: PromiseWithResolvers<void> | undefined;

  constructor(cancelled: (reason: unknown) => void) {
    this.readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => this.makeRoom(),
        cancel: (reason) => {
          this.controller = undefined;
          cancelled(reason);
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: MAX_UNREAD }),
    );
  }

  write(chunk: string | Uint8Array): Promise<void> | undefined {
    this.controller?.enqueue(new Uint8Array(Buffer.from(chunk)));
    if ((this.controller?.desiredSize ?? 1) > 0) {
      return undefined;
    }
    this.room ??= Promise.withResolvers();
    return this.room.promise;
  }

  end(): void {
    this.controller?.close();
    this.controller = undefined;
  }

  fail(reason: unknown): void {
    this.controller?.error(reason);
    this.controller = undefined;
    this.makeRoom();
  }

  private makeRoom(): void {
    this.room?.resolve();
    this.room = undefined;
  }
}

function responseOf(
  body: Body,
  { status, headers: sent, cookies }: Omit<OutgoingResponse, 'body' | 'head'>,
): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(sent)) {
    if (name !== 'set-cookie') {
      headers.set(name, value);
    }
  }
  for (const cookie of setCookies(sent, cookies)) {
    headers.append('set-cookie', cookie);
  }
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
    status,
    headers,
  });
}
