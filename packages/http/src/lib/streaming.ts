import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';

import {
  type Presence,
  type PresenceEntry,
  type PresenceJoin,
  settings,
  type SubscribeOptions,
  type TopicSource,
} from '@tessellation/core';
import { PerDelivery } from '@tessellation/core/integration';

import { Html } from './html.js';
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
    /** Frees what the body holds when it is never opened, as when answering HEAD. */
    readonly release?: () => unknown,
  ) {
    contexts.set(this, AsyncLocalStorage.snapshot());
  }
}

type RunInContext = <R>(fn: () => R) => R;

const contexts = new WeakMap<StreamBody, RunInContext>();

export function contextOf(body: StreamBody): RunInContext {
  return contexts.get(body) ?? ((fn) => fn());
}

export class EventStreamBody extends StreamBody {
  constructor(
    open: (signal: AbortSignal) => AsyncIterable<StreamChunk>,
    readonly compress: boolean,
  ) {
    super(open, true);
  }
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
 * r.get('/orders.ndjson', {
 *   handler: ({ signal }) =>
 *     stream(inject(Orders).lines({ signal }), { contentType: 'application/x-ndjson' }),
 * });
 * ```
 */
export function stream(
  source: AsyncIterable<StreamChunk>,
  options: StreamOptions = {},
): Reply<StreamBody> {
  const body = new StreamBody(
    () => source,
    false,
    () => releaseSource(source),
  );
  return new Reply(options.status ?? 200, body, {
    headers: {
      ...lowerCaseKeys(options.headers),
      'content-type': options.contentType ?? 'application/octet-stream',
    },
  });
}

export function releaseSource(source: AsyncIterable<StreamChunk>): unknown {
  if (source instanceof Readable) {
    return source.destroy();
  }
  if (source instanceof ReadableStream) {
    return source.cancel();
  }
  return 'return' in source && typeof source.return === 'function'
    ? Reflect.apply(source.return, source, [])
    : undefined;
}

/** One server-sent event. */
export interface ServerSentEvent {
  /** Sent as is if a string or `html`, otherwise as JSON. */
  data?: unknown;
  /** The event type, for `addEventListener(type)` in the browser. */
  event?: string;
  /** Sent back by the browser in `Last-Event-ID` when it reconnects. */
  id?: string;
  /** How long the browser waits before reconnecting, such as `5s`. */
  retry?: settings.Duration;
  /** A comment line, ignored by clients. */
  comment?: string;
}

/** Sends events on a stream opened with the push form of `sse()`. */
export interface EventSink {
  /** Queues an event. Returns false if the stream has ended. */
  send: (event: ServerSentEvent) => boolean;
  /**
   * Sends the values published to `topic` from now on as the data of events,
   * until the stream ends or the returned function is called. Each value is
   * encoded once however many streams it goes to.
   */
  subscribe: <T, K>(
    topic: TopicSource<T, K>,
    options?: EventSubscribeOptions<T, K>,
  ) => () => void;
  /** Adds someone to a presence, until the stream ends or the returned entry leaves. */
  join: <T>(presence: Presence<T>, member: PresenceJoin<T>) => PresenceEntry<T>;
  /** Ends the stream. */
  close: () => void;
  /** Aborted when the stream ends, for whatever reason. */
  readonly signal: AbortSignal;
}

/** Options of `subscribe()` on a stream opened with the push form of `sse()`. */
export interface EventSubscribeOptions<T, K> extends SubscribeOptions<K> {
  /** The type of the events, for `addEventListener(type)` in the browser. */
  event?: string;
  /** Sends only the values it accepts. */
  filter?: (value: T) => boolean;
  /**
   * Turns a value into the event's data. Defaults to JSON. Streams that pass
   * the same function share its result for each value.
   */
  encode?: (value: T) => string;
}

export interface SseOptions {
  /** Time between keep-alive comments. Defaults to 15s; 0 disables them. */
  heartbeat?: settings.Duration;
  /** Tells the browser how long to wait before reconnecting, such as `5s`. */
  retry?: settings.Duration;
  /** Events a slow client may fall behind by before the stream closes. Defaults to 1000. */
  maxQueue?: number;
  /**
   * Compresses the events when `http.compression` is enabled and the client
   * accepts it. Defaults to false: each open stream then holds a compressor's
   * memory, 300 KB to 900 KB, for as long as it lasts.
   */
  compress?: boolean;
  headers?: Record<string, string>;
}

type Cleanup = () => void;
export type StreamCleanup = Cleanup | Promise<Cleanup | undefined> | undefined;
type PushSource = (events: EventSink) => StreamCleanup;

/**
 * A stream of server-sent events, from an async iterable of events or a
 * function that pushes them and returns a cleanup function.
 *
 * ```ts
 * r.get('/orders/events', {
 *   handler: () =>
 *     sse((events) =>
 *       events.subscribe(inject(OrderEvents), { event: 'order' }),
 *     ),
 * });
 * ```
 */
export function sse(
  source: AsyncIterable<ServerSentEvent> | PushSource,
  options: SseOptions = {},
): Reply<StreamBody> {
  const heartbeat = settings.toMilliseconds(
    options.heartbeat ?? '15s',
    'sse() heartbeat',
  );
  const maxQueue = options.maxQueue ?? 1000;
  if (!Number.isFinite(heartbeat)) {
    throw new TypeError('sse() needs a finite heartbeat.');
  }
  if (Number.isNaN(maxQueue) || maxQueue < 1) {
    throw new TypeError(
      `sse() needs a maxQueue of at least 1, not ${maxQueue}.`,
    );
  }
  if (options.retry !== undefined) {
    encodeEvent({ retry: options.retry });
  }

  const body = new EventStreamBody(
    (signal) =>
      eventStream(
        typeof source === 'function'
          ? new PushedEvents(source, signal, maxQueue)
          : source,
        signal,
        { heartbeat, retry: options.retry },
      ),
    options.compress ?? false,
  );
  return new Reply(200, body, {
    headers: {
      ...lowerCaseKeys(options.headers),
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    },
  });
}

/** Encodes one event in the `text/event-stream` format. */
export function encodeEvent(event: ServerSentEvent): string {
  let text = '';
  if (event.comment !== undefined) {
    text += prefixLines(':', event.comment);
  }
  if (event.event !== undefined) {
    text += `event: ${singleLine(event.event, 'event')}\n`;
  }
  if (event.id !== undefined) {
    text += `id: ${eventId(event.id)}\n`;
  }
  if (event.retry !== undefined) {
    text += `retry: ${retryDelay(event.retry)}\n`;
  }
  if (event.data !== undefined) {
    text += prefixLines('data:', eventData(event.data));
  }
  return `${text}\n`;
}

function prefixLines(field: string, value: string): string {
  let text = '';
  for (const line of value.split(/\r\n|\r|\n/)) {
    text += `${field} ${line}\n`;
  }
  return text;
}

function eventId(id: string): string {
  if (id.includes('\0')) {
    throw new TypeError('A server-sent event id cannot contain NUL.');
  }
  return singleLine(id, 'id');
}

function retryDelay(value: settings.Duration): number {
  const retry = settings.toMilliseconds(value, 'server-sent event retry');
  if (!Number.isSafeInteger(retry)) {
    throw new TypeError(
      `A server-sent event retry must be a whole number of milliseconds, not ${retry}.`,
    );
  }
  return retry;
}

function eventData(value: unknown): string {
  const data =
    typeof value === 'string' || value instanceof Html
      ? String(value)
      : JSON.stringify(value);
  if (typeof data !== 'string') {
    throw new TypeError('The server-sent event data cannot be sent as JSON.');
  }
  return data;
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

interface StreamTiming {
  readonly heartbeat: number;
  readonly retry: settings.Duration | undefined;
}

async function* eventStream(
  events: AsyncIterable<ServerSentEvent | string>,
  signal: AbortSignal,
  { heartbeat, retry }: StreamTiming,
): AsyncGenerator<string> {
  yield retry === undefined ? KEEP_ALIVE : encodeEvent({ retry });

  const iterator = events[Symbol.asyncIterator]();
  let next: Promise<IteratorResult<ServerSentEvent | string>> | undefined;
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
      const { value } = result;
      yield typeof value === 'string' ? value : encodeEvent(value);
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

const encodings = new PerDelivery<string | undefined, string>();
const encodedData = new PerDelivery<unknown, string>();

class PushedEvents implements AsyncIterable<string> {
  private readonly queue: string[] = [];
  private readonly controller = new AbortController();
  private readonly setUp: Promise<void>;
  private wake: (() => void) | undefined;
  private failure: { error: unknown } | undefined;
  private cleanup: Cleanup | undefined;

  constructor(
    setup: PushSource,
    signal: AbortSignal,
    private readonly maxQueue: number,
  ) {
    if (signal.aborted) {
      this.end();
    } else {
      signal.addEventListener('abort', this.end, { once: true });
    }
    const sink: EventSink = {
      signal: this.controller.signal,
      send: (event) => this.send(event),
      subscribe: (topic, options) => this.subscribe(topic, options),
      join: (presence, member) => this.join(presence, member),
      close: this.end,
    };
    this.setUp = this.start(setup, sink).catch((error: unknown) => {
      this.failure = { error };
      this.end();
    });
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    await this.setUp;
    for (;;) {
      const event = this.queue.shift();
      if (event !== undefined) {
        yield event;
        continue;
      }
      if (this.failure !== undefined) {
        throw this.failure.error;
      }
      if (this.controller.signal.aborted) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
  }

  private readonly end = (): void => {
    if (this.controller.signal.aborted) {
      return;
    }
    this.controller.abort();
    this.wake?.();
    try {
      this.cleanup?.();
    } catch (error) {
      this.failure ??= { error };
    }
  };

  private async start(setup: PushSource, sink: EventSink): Promise<void> {
    const result = await setup(sink);
    if (typeof result !== 'function') {
      return;
    }
    if (this.controller.signal.aborted) {
      result();
    } else {
      this.cleanup = result;
    }
  }

  private send(event: ServerSentEvent): boolean {
    return !this.ended() && this.push(encodeEvent(event));
  }

  private subscribe<T, K>(
    topic: TopicSource<T, K>,
    options: EventSubscribeOptions<T, K> = {},
  ): () => void {
    if (this.ended()) {
      return () => undefined;
    }
    const { event, filter, encode, ...subscribeOptions } = options;
    const encoded = (data: T): string =>
      encode === undefined
        ? encodings.get(event, () => encodeEvent({ event, data }))
        : encodeEvent({
            event,
            data: encodedData.get(encode, () => encode(data)),
          });
    const stop = topic.subscribe((data) => {
      if (!this.ended() && (filter === undefined || filter(data))) {
        this.push(encoded(data));
      }
    }, subscribeOptions);
    if (this.ended()) {
      stop();
    }
    this.controller.signal.addEventListener('abort', stop, { once: true });
    return stop;
  }

  private join<T>(
    presence: Presence<T>,
    member: PresenceJoin<T>,
  ): PresenceEntry<T> {
    if (this.ended()) {
      return { update: () => undefined, leave: () => undefined };
    }
    const entry = presence.join(member);
    this.controller.signal.addEventListener('abort', entry.leave, {
      once: true,
    });
    return entry;
  }

  private ended(): boolean {
    return this.controller.signal.aborted;
  }

  private push(text: string): boolean {
    if (this.queue.length >= this.maxQueue) {
      this.failure = {
        error: new Error(
          `The client fell ${this.maxQueue} events behind; closing the event stream.`,
        ),
      };
      this.queue.length = 0;
      this.end();
      return false;
    }
    this.queue.push(text);
    this.wake?.();
    return true;
  }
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
