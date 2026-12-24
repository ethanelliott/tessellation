import { AsyncLocalStorage } from 'node:async_hooks';

import {
  type Injector,
  type Logger,
  runInInjectionContext,
  type SubscribeOptions,
  type Topic,
} from '@tessellation/core';
import { PerDelivery, randomHex } from '@tessellation/core/integration';

import { Reply } from './reply.js';

/** A WebSocket connection, as seen by handlers. */
export interface WebSocketConnection<Data = unknown> {
  /** Unique per connection; also on log records written by its handlers. */
  readonly id: string;
  /** What the route's `upgrade` returned. */
  readonly data: Data;
  readonly remoteAddress: string;
  /** The subprotocol agreed with the client, or an empty string for none. */
  readonly protocol: string;
  /** Sends a message. False, and the message is dropped, if the socket is closed or already has more than `http.websocket.maxBackpressure` waiting. */
  send: (message: string | Uint8Array) => boolean;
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
    topic: Topic<T, K>,
    options?: WebSocketSubscribeOptions<T, K>,
  ) => () => void;
}

export interface WebSocketSubscribeOptions<T, K> extends SubscribeOptions<K> {
  /**
   * Turns a value into a message. Defaults to `JSON.stringify`. Sockets that
   * pass the same function share its result for each value, so define it once
   * rather than in `open` when a topic has many subscribers.
   */
  encode?: (value: T) => string | Uint8Array;
  /**
   * Sends only the values it accepts, such as the ones this socket did not
   * publish: `filter: (message) => message.from !== socket.id`.
   */
  filter?: (value: T) => boolean;
}

/** What a transport provides for one upgraded connection. */
export interface TransportSocket {
  readonly remoteAddress: string;
  send: (message: string | Uint8Array) => boolean;
  close: (code?: number, reason?: string) => void;
}

export interface WebSocketHandlers<Data> {
  open?: (socket: WebSocketConnection<Data>) => unknown;
  /** Text frames arrive as strings, binary frames as bytes. */
  message?: (
    socket: WebSocketConnection<Data>,
    message: string | Uint8Array,
  ) => unknown;
  close?: (
    socket: WebSocketConnection<Data>,
    code: number,
    reason: string,
  ) => unknown;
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
  return AsyncLocalStorage.snapshot();
}

export interface SessionLifecycle {
  readonly opened: (session: WebSocketSession) => void;
  readonly closed: (session: WebSocketSession) => void;
}

export interface SessionOptions {
  readonly route: string;
  readonly handlers: WebSocketHandlers<unknown>;
  readonly protocol: string;
  readonly reply: UpgradeReply;
  readonly injector: Injector;
  readonly logger: Logger;
  readonly lifecycle: SessionLifecycle;
  readonly release?: (() => void) | undefined;
}

/** One accepted WebSocket connection. */
export class WebSocketSession {
  readonly id = randomHex(8);
  private socket: WebSocketFacade | undefined;
  private ended = false;

  readonly route: string;
  readonly protocol: string;
  private readonly handlers: WebSocketHandlers<unknown>;
  private readonly reply: UpgradeReply;
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly lifecycle: SessionLifecycle;
  private readonly release: (() => void) | undefined;

  constructor(options: SessionOptions) {
    this.route = options.route;
    this.protocol = options.protocol;
    this.handlers = options.handlers;
    this.reply = options.reply;
    this.injector = options.injector;
    this.logger = options.logger;
    this.lifecycle = options.lifecycle;
    this.release = options.release;
  }

  /** Called by the transport once the handshake completes. */
  opened(transport: TransportSocket): void {
    this.socket = new WebSocketFacade(this, this.reply.data, transport);
    this.lifecycle.opened(this);
    void this.call('open', (handlers, socket) => handlers.open?.(socket));
  }

  received(message: string | Uint8Array): void {
    void this.call('message', (handlers, socket) =>
      handlers.message?.(socket, message),
    );
  }

  closed(code: number, reason: string): void {
    if (this.socket === undefined || this.socket.closed === 'reported') {
      return;
    }
    this.socket.closed = 'reported';
    this.socket.unsubscribeAll();
    this.lifecycle.closed(this);
    const result = this.call('close', (handlers, socket) =>
      handlers.close?.(socket, code, reason),
    );
    void Promise.resolve(result).finally(() => this.end());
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
      handlers: WebSocketHandlers<unknown>,
      socket: WebSocketConnection,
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

const messages = new PerDelivery<unknown, string | Uint8Array>();

class WebSocketFacade implements WebSocketConnection {
  closed: boolean | 'reported' = false;
  private readonly subscriptions = new Set<() => void>();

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

  send(message: string | Uint8Array): boolean {
    return this.closed === false && this.transport.send(message);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed === false) {
      this.closed = true;
      this.transport.close(code, reason);
    }
  }

  subscribe<T, K>(
    topic: Topic<T, K>,
    options: WebSocketSubscribeOptions<T, K> = {},
  ): () => void {
    if (this.closed !== false) {
      return () => undefined;
    }
    const { encode = JSON.stringify, filter, ...subscribeOptions } = options;
    const stop = topic.subscribe((value) => {
      if (filter === undefined || filter(value)) {
        this.send(messages.get(encode, () => encode(value)));
      }
    }, subscribeOptions);
    const unsubscribe = (): void => {
      stop();
      this.subscriptions.delete(unsubscribe);
    };
    this.subscriptions.add(unsubscribe);
    return unsubscribe;
  }

  unsubscribeAll(): void {
    for (const unsubscribe of [...this.subscriptions]) {
      unsubscribe();
    }
  }
}
