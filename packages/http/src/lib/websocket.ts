import { AsyncLocalStorage } from 'node:async_hooks';

import {
  type Injector,
  type Logger,
  type Presence,
  type PresenceEntry,
  type PresenceJoin,
  runInInjectionContext,
  type SubscribeOptions,
  type TopicSource,
} from '@tessellation/core';
import {
  PerDelivery,
  randomHex,
  runForClient,
} from '@tessellation/core/integration';

import type { Decoded, MessageCodec } from './message-codec.js';
import { MessageQueue } from './message-queue.js';
import { Reply } from './reply.js';

/** A WebSocket connection, as seen by handlers. */
export interface WebSocketConnection<
  Data = unknown,
  Sent = string | Uint8Array,
> {
  /** Unique per connection; also on log records written by its handlers. */
  readonly id: string;
  /** What the route's `upgrade` returned. */
  readonly data: Data;
  readonly remoteAddress: string;
  /** The subprotocol agreed with the client, or an empty string for none. */
  readonly protocol: string;
  /** Sends a message, as JSON on a route with a `sends` schema. False, and the message is dropped, if the socket is closed or already has more than `http.websocket.maxBackpressure` waiting. */
  send: (message: Sent) => boolean;
  close: (code?: number, reason?: string) => void;
  /**
   * Sends the values published to `topic` from now on, until the socket
   * closes or the returned function is called.
   *
   * ```ts
   * open: (socket) =>
   *   socket.subscribe(inject(ChatMessages), { key: socket.data.room }),
   * ```
   */
  subscribe: <T, K>(
    topic: TopicSource<T, K>,
    options?: WebSocketSubscribeOptions<T, K>,
  ) => () => void;
  /**
   * Adds someone to a presence, until the socket closes or the returned entry
   * leaves.
   *
   * ```ts
   * open: (socket) => {
   *   const { room: key, user } = socket.data;
   *   socket.join(inject(RoomPresence), { key, id: user.id, value: user });
   *   socket.subscribe(inject(RoomPresence), { key });
   * },
   * ```
   */
  join: <T>(presence: Presence<T>, member: PresenceJoin<T>) => PresenceEntry<T>;
}

export interface WebSocketSubscribeOptions<T, K> extends SubscribeOptions<K> {
  /**
   * Turns a value into a message. Defaults to JSON, with only the properties
   * the route's `sends` schema declares if it has one. Sockets that
   * pass the same function share its result for each value, so define it once
   * rather than in `open` when a topic has many subscribers. It must then not
   * depend on who receives it, as `principal()` does.
   */
  encode?: (value: T) => string | Uint8Array;
  /**
   * Sends only the values it accepts, such as the ones this socket did not
   * publish: `filter: (message) => message.from !== socket.id`. It runs for
   * this socket, so `principal()` is who opened it.
   */
  filter?: (value: T) => boolean;
}

/** What a transport provides for one upgraded connection. */
export interface TransportSocket {
  readonly remoteAddress: string;
  send: (message: string | Uint8Array) => boolean;
  close: (code?: number, reason?: string) => void;
  /** Stops reading messages, where the transport can. */
  pause?: () => void;
  resume?: () => void;
}

export interface WebSocketHandlers<
  Data,
  Received = string | Uint8Array,
  Sent = string | Uint8Array,
> {
  open?: (socket: WebSocketConnection<Data, Sent>) => unknown;
  /**
   * Text frames arrive as strings and binary frames as bytes or, on a route
   * with a `receives` schema, as the value it accepted.
   */
  message?: (
    socket: WebSocketConnection<Data, Sent>,
    message: Received,
  ) => unknown;
  /**
   * Called for a message the `receives` schema refuses, with what is wrong
   * with it. Without this handler the socket is closed with 1007.
   */
  invalid?: (
    socket: WebSocketConnection<Data, Sent>,
    problem: string,
  ) => unknown;
  close?: (
    socket: WebSocketConnection<Data, Sent>,
    code: number,
    reason: string,
  ) => unknown;
}

export interface ErasedHandlers extends WebSocketHandlers<
  unknown,
  unknown,
  unknown
> {
  readonly codec?: MessageCodec;
}

/** The reply that accepts an upgrade; the transport completes the handshake. */
export class UpgradeReply extends Reply<undefined> {
  constructor(
    readonly data: unknown,
    /** Runs a function in the async context of the upgrade request. */
    readonly snapshot: <R>(fn: () => R) => R,
  ) {
    super(101, undefined);
  }
}

export function captureContext(): <R>(fn: () => R) => R {
  return runForClient(() => AsyncLocalStorage.snapshot());
}

export interface SessionLifecycle {
  readonly opened: (session: WebSocketSession) => void;
  readonly closed: (session: WebSocketSession) => void;
}

export interface SessionOptions {
  readonly route: string;
  readonly handlers: ErasedHandlers;
  readonly protocol: string;
  readonly reply: UpgradeReply;
  readonly injector: Injector;
  readonly logger: Logger;
  readonly lifecycle: SessionLifecycle;
  readonly maxRunning: number;
  readonly release?: (() => void) | undefined;
}

/** One accepted WebSocket connection. */
export class WebSocketSession {
  readonly id = randomHex(8);
  private socket: WebSocketFacade | undefined;
  private ended = false;

  readonly route: string;
  readonly protocol: string;
  private decoding: Promise<void> | undefined;
  private readonly handlers: ErasedHandlers;
  private readonly reply: UpgradeReply;
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly lifecycle: SessionLifecycle;
  private readonly release: (() => void) | undefined;
  private readonly messages: MessageQueue;
  private transport: TransportSocket | undefined;

  constructor(options: SessionOptions) {
    this.route = options.route;
    this.protocol = options.protocol;
    this.handlers = options.handlers;
    this.reply = options.reply;
    this.injector = options.injector;
    this.logger = options.logger;
    this.lifecycle = options.lifecycle;
    this.release = options.release;
    this.messages = new MessageQueue({
      limit: options.maxRunning,
      handle: (message) => this.handle(message),
      pause: () => this.transport?.pause?.(),
      resume: () => this.transport?.resume?.(),
      overflow: () => this.close(1013, 'Too many messages are waiting'),
    });
  }

  /** Called by the transport once the handshake completes. */
  opened(transport: TransportSocket): void {
    this.transport = transport;
    this.socket = new WebSocketFacade(this, this.reply.data, transport);
    this.socket.encode = this.handlers.codec?.encode;
    this.lifecycle.opened(this);
    void this.call('open', (handlers, socket) => handlers.open?.(socket));
  }

  received(message: string | Uint8Array): void {
    this.messages.add(message);
  }

  private handle(message: string | Uint8Array): Promise<void> | undefined {
    const decode = this.handlers.codec?.decode;
    if (decode === undefined) {
      return this.accept({ ok: true, value: message });
    }
    const decoded = decode(message);
    if (this.decoding === undefined && !(decoded instanceof Promise)) {
      return this.accept(decoded);
    }
    let work: Promise<void> | undefined;
    const decoding = Promise.all([decoded, this.decoding])
      .then(([result]) => {
        work = this.accept(result);
      })
      .catch((error: unknown) => this.fail('message', error))
      .finally(() => {
        if (this.decoding === decoding) {
          this.decoding = undefined;
        }
      });
    this.decoding = decoding;
    return decoding.then(() => work);
  }

  private accept(decoded: Decoded): Promise<void> | undefined {
    if (decoded.ok) {
      return this.call('message', (handlers, socket) =>
        handlers.message?.(socket, decoded.value),
      );
    }
    if (this.handlers.invalid === undefined) {
      this.close(1007, closeReason(decoded.problem));
      return undefined;
    }
    return this.call('invalid', (handlers, socket) =>
      handlers.invalid?.(socket, decoded.problem),
    );
  }

  closed(code: number, reason: string): void {
    if (this.socket === undefined || this.socket.closed === 'reported') {
      return;
    }
    this.socket.closed = 'reported';
    this.socket.release();
    this.lifecycle.closed(this);
    this.messages.whenEmpty(() => {
      const result = this.call('close', (handlers, socket) =>
        handlers.close?.(socket, code, reason),
      );
      void Promise.resolve(result).finally(() => this.end());
    });
  }

  /** Called by the transport when the handshake did not complete. */
  abandon(): void {
    if (this.socket === undefined) {
      this.end();
    }
  }

  private end(): void {
    if (!this.ended) {
      this.ended = true;
      this.release?.();
    }
  }

  /** Closes the connection. */
  close(code: number, reason: string): void {
    this.socket?.close(code, reason);
  }

  private call(
    event: string,
    invoke: (
      handlers: ErasedHandlers,
      socket: WebSocketConnection<unknown, unknown>,
    ) => unknown,
  ): Promise<void> | undefined {
    const socket = this.socket;
    if (socket === undefined) {
      return undefined;
    }
    return this.reply.snapshot(() => {
      let result: unknown;
      try {
        result = runInInjectionContext(this.injector, () =>
          invoke(this.handlers, socket),
        );
      } catch (error) {
        this.fail(event, error);
        return undefined;
      }
      if (result instanceof Promise) {
        return result.then(
          () => undefined,
          (error: unknown) => this.fail(event, error),
        );
      }
      return undefined;
    });
  }

  private fail(event: string, error: unknown): void {
    this.logger.error('WebSocket handler failed', {
      event,
      route: this.route,
      connection: this.id,
      err: error,
    });
    this.socket?.close(1011, 'Internal error');
  }
}

const MAX_REASON = 120;

function closeReason(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return bytes.length <= MAX_REASON
    ? text
    : `${new TextDecoder().decode(bytes.subarray(0, MAX_REASON - 6)).replace(/\uFFFD$/, '')}…`;
}

const messages = new PerDelivery<unknown, string | Uint8Array>();

class WebSocketFacade implements WebSocketConnection<unknown, unknown> {
  closed: boolean | 'reported' = false;
  encode: ((value: unknown) => string) | undefined;
  private readonly held = new Set<() => void>();

  readonly id: string;
  readonly protocol: string;

  constructor(
    { id, protocol }: { readonly id: string; readonly protocol: string },
    readonly data: unknown,
    private readonly transport: TransportSocket,
  ) {
    this.id = id;
    this.protocol = protocol;
  }

  get remoteAddress(): string {
    return this.transport.remoteAddress;
  }

  send(message: unknown): boolean {
    return this.deliver(
      this.encode === undefined
        ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- without a schema, sockets are typed to send text and bytes.
          (message as string | Uint8Array)
        : this.encode(message),
    );
  }

  private deliver(message: string | Uint8Array): boolean {
    return this.closed === false && this.transport.send(message);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed === false) {
      this.closed = true;
      this.transport.close(code, reason);
    }
  }

  subscribe<T, K>(
    topic: TopicSource<T, K>,
    options: WebSocketSubscribeOptions<T, K> = {},
  ): () => void {
    if (this.closed !== false) {
      return () => undefined;
    }
    const {
      encode = this.encode ?? JSON.stringify,
      filter,
      ...subscribeOptions
    } = options;
    const stop = topic.subscribe((value) => {
      if (filter === undefined || filter(value)) {
        this.deliver(messages.get(encode, () => encode(value)));
      }
    }, subscribeOptions);
    return this.untilClosed(stop);
  }

  join<T>(presence: Presence<T>, member: PresenceJoin<T>): PresenceEntry<T> {
    if (this.closed !== false) {
      return { update: () => undefined, leave: () => undefined };
    }
    const { update, leave } = presence.join(member);
    return { update, leave: this.untilClosed(leave) };
  }

  release(): void {
    for (const stop of [...this.held]) {
      stop();
    }
  }

  private untilClosed(stop: () => void): () => void {
    const once = (): void => {
      stop();
      this.held.delete(once);
    };
    this.held.add(once);
    return once;
  }
}
