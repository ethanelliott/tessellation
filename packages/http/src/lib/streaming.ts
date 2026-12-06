import { Reply } from './reply.js';

/** A piece of a streamed response: text (sent as UTF-8) or bytes. */
export type StreamChunk = string | Uint8Array;

/** The body of a streamed reply. */
export class StreamBody {
  constructor(
    /** Starts producing chunks. `signal` is aborted when the response ends. */
    readonly open: (signal: AbortSignal) => AsyncIterable<StreamChunk>,
    /** End the response at once when the server shuts down. */
    readonly endOnShutdown = false,
  ) {}
}

export interface StreamOptions {
  /** Defaults to 200. */
  status?: number;
  /** Defaults to `application/octet-stream`. */
  contentType?: string;
  headers?: Record<string, string>;
}

/**
 * A response streamed from an async iterable of strings or bytes. A source
 * that fails mid-way closes the connection.
 *
 * ```ts
 * r.get('/export.csv', {
 *   handler: ({ signal }) =>
 *     stream(inject(Orders).csvRows({ signal }), { contentType: 'text/csv' }),
 * });
 * ```
 */
export function stream(
  source: AsyncIterable<StreamChunk>,
  options: StreamOptions = {},
): Reply<StreamBody> {
  return new Reply(options.status ?? 200, new StreamBody(() => source), {
    ...lowerCaseKeys(options.headers),
    'content-type': options.contentType ?? 'application/octet-stream',
  });
}

/** One server-sent event. */
export interface ServerSentEvent {
  /** Sent as is if a string, otherwise as JSON. */
  data?: unknown;
  /** The event type, for `addEventListener(type)` in the browser. */
  event?: string;
  /** Sent back by the browser in `Last-Event-ID` when it reconnects. */
  id?: string;
  /** How long the browser waits before reconnecting, in milliseconds. */
  retry?: number;
  /** A comment line, ignored by clients. */
  comment?: string;
}

/** Sends events on a stream opened with the push form of `sse()`. */
export interface EventSink {
  /** Queues an event. Returns false if the stream has ended. */
  send: (event: ServerSentEvent) => boolean;
  /** Ends the stream. */
  close: () => void;
  /** Aborted when the stream ends, for whatever reason. */
  readonly signal: AbortSignal;
}

export interface SseOptions {
  /** Milliseconds between keep-alive comments. Defaults to 15s; 0 disables them. */
  heartbeat?: number;
  /** Tells the browser how long to wait before reconnecting, in milliseconds. */
  retry?: number;
  /** Events a slow client may fall behind by before the stream closes. Defaults to 1000. */
  maxQueue?: number;
  headers?: Record<string, string>;
}

type Cleanup = () => void;
type PushSource = (
  events: EventSink,
) => Cleanup | Promise<Cleanup | undefined> | undefined;

/**
 * A stream of server-sent events, from an async iterable of events or a
 * function that pushes them and returns a cleanup function.
 *
 * ```ts
 * r.get('/orders/events', {
 *   handler: () =>
 *     sse((events) =>
 *       inject(OrderEvents).subscribe((order) =>
 *         events.send({ event: 'order', data: order }),
 *       ),
 *     ),
 * });
 * ```
 */
export function sse(
  source: AsyncIterable<ServerSentEvent> | PushSource,
  options: SseOptions = {},
): Reply<StreamBody> {
  const heartbeat = options.heartbeat ?? 15_000;
  const maxQueue = options.maxQueue ?? 1000;
  if (heartbeat < 0 || !Number.isFinite(heartbeat)) {
    throw new TypeError(
      `sse() needs a heartbeat of 0 or more milliseconds, not ${heartbeat}.`,
    );
  }
  if (Number.isNaN(maxQueue) || maxQueue < 1) {
    throw new TypeError(
      `sse() needs a maxQueue of at least 1, not ${maxQueue}.`,
    );
  }
  if (options.retry !== undefined) {
    encodeEvent({ retry: options.retry });
  }

  const body = new StreamBody(
    (signal) =>
      eventStream(
        typeof source === 'function'
          ? pushed(source, signal, maxQueue)
          : source,
        signal,
        heartbeat,
        options.retry,
      ),
    true,
  );
  return new Reply(200, body, {
    ...lowerCaseKeys(options.headers),
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  });
}

/** Encodes one event in the `text/event-stream` format. */
export function encodeEvent(event: ServerSentEvent): string {
  let text = '';
  if (event.comment !== undefined) {
    for (const line of event.comment.split(/\r\n|\r|\n/)) {
      text += `: ${line}\n`;
    }
  }
  if (event.event !== undefined) {
    text += `event: ${singleLine(event.event, 'event')}\n`;
  }
  if (event.id !== undefined) {
    if (event.id.includes('\0')) {
      throw new TypeError('A server-sent event id cannot contain NUL.');
    }
    text += `id: ${singleLine(event.id, 'id')}\n`;
  }
  if (event.retry !== undefined) {
    if (!Number.isSafeInteger(event.retry) || event.retry < 0) {
      throw new TypeError(
        `A server-sent event retry must be a whole number of milliseconds, not ${event.retry}.`,
      );
    }
    text += `retry: ${event.retry}\n`;
  }
  if (event.data !== undefined) {
    const data =
      typeof event.data === 'string' ? event.data : JSON.stringify(event.data);
    if (typeof data !== 'string') {
      throw new TypeError('The server-sent event data cannot be sent as JSON.');
    }
    for (const line of data.split(/\r\n|\r|\n/)) {
      text += `data: ${line}\n`;
    }
  }
  return `${text}\n`;
}

function singleLine(value: string, field: string): string {
  if (/[\r\n]/.test(value)) {
    throw new TypeError(
      `A server-sent event ${field} cannot contain a line break.`,
    );
  }
  return value;
}

const KEEP_ALIVE = ':\n\n';

async function* eventStream(
  events: AsyncIterable<ServerSentEvent>,
  signal: AbortSignal,
  heartbeat: number,
  retry: number | undefined,
): AsyncGenerator<string> {
  yield retry === undefined ? KEEP_ALIVE : encodeEvent({ retry });

  const iterator = events[Symbol.asyncIterator]();
  let next: Promise<IteratorResult<ServerSentEvent>> | undefined;
  try {
    while (!signal.aborted) {
      next ??= iterator.next();
      const result = await raceHeartbeat(next, heartbeat, signal);
      if (result === 'heartbeat') {
        yield KEEP_ALIVE;
        continue;
      }
      next = undefined;
      if (result === 'aborted' || result.done === true) {
        return;
      }
      yield encodeEvent(result.value);
    }
  } finally {
    await iterator.return?.();
  }
}

function raceHeartbeat<T>(
  next: Promise<T>,
  heartbeat: number,
  signal: AbortSignal,
): Promise<T | 'heartbeat' | 'aborted'> {
  return new Promise((resolve, reject) => {
    const timer =
      heartbeat > 0
        ? setTimeout(() => finish('heartbeat'), heartbeat)
        : undefined;
    const onAbort = (): void => finish('aborted');
    function finish(value: T | 'heartbeat' | 'aborted'): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    next.then(finish, (error: unknown) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

function pushed(
  setup: PushSource,
  signal: AbortSignal,
  maxQueue: number,
): AsyncIterable<ServerSentEvent> {
  const queue: ServerSentEvent[] = [];
  const controller = new AbortController();
  let wake: (() => void) | undefined;
  let failure: { error: unknown } | undefined;
  let cleanup: Cleanup | undefined;

  const end = (): void => {
    if (!controller.signal.aborted) {
      controller.abort();
      wake?.();
      try {
        cleanup?.();
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  if (signal.aborted) {
    end();
  } else {
    signal.addEventListener('abort', end, { once: true });
  }

  const sink: EventSink = {
    signal: controller.signal,
    send(event) {
      if (controller.signal.aborted) {
        return false;
      }
      encodeEvent(event);
      if (queue.length >= maxQueue) {
        failure = {
          error: new Error(
            `The client fell ${maxQueue} events behind; closing the event stream.`,
          ),
        };
        queue.length = 0;
        end();
        return false;
      }
      queue.push(event);
      wake?.();
      return true;
    },
    close: end,
  };

  const setUp = (async () => {
    const result = await setup(sink);
    if (typeof result === 'function') {
      if (controller.signal.aborted) {
        result();
      } else {
        cleanup = result;
      }
    }
  })().catch((error: unknown) => {
    failure = { error };
    end();
  });

  return {
    async *[Symbol.asyncIterator]() {
      await setUp;
      for (;;) {
        const event = queue.shift();
        if (event !== undefined) {
          yield event;
          continue;
        }
        if (failure !== undefined) {
          throw failure.error;
        }
        if (controller.signal.aborted) {
          return;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    },
  };
}

function lowerCaseKeys(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    result[name.toLowerCase()] = value;
  }
  return result;
}
