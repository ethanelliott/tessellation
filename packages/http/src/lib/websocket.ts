import { AsyncLocalStorage } from 'node:async_hooks';

import {
  type Injector,
  type Logger,
  randomHex,
  runInInjectionContext,
} from '@tessellation/core';

import { Reply } from './reply.js';

/** A WebSocket connection, as seen by handlers. */
export interface WebSocket<Data = unknown> {
  /** Unique per connection; also on log records written by its handlers. */
  readonly id: string;
  /** What the route's `upgrade` returned. */
  readonly data: Data;
  readonly remoteAddress: string;
  /** Sends a message. False if the socket is closed or backed up. */
  send: (message: string | Uint8Array) => boolean;
  close: (code?: number, reason?: string) => void;
  /** Receives messages published to `topic`. */
  subscribe: (topic: string) => void;
  unsubscribe: (topic: string) => void;
  /** Sends to every other subscriber of `topic`. */
  publish: (topic: string, message: string | Uint8Array) => void;
}

/** What a transport provides for one upgraded connection. */
export interface TransportSocket {
  readonly remoteAddress: string;
  send: (message: string | Uint8Array) => boolean;
  close: (code?: number, reason?: string) => void;
  subscribe: (topic: string) => void;
  unsubscribe: (topic: string) => void;
  publish: (topic: string, message: string | Uint8Array) => void;
}

export interface WebSocketHandlers<Data> {
  open?: (socket: WebSocket<Data>) => unknown;
  /** Text frames arrive as strings, binary frames as bytes. */
  message?: (socket: WebSocket<Data>, message: string | Uint8Array) => unknown;
  close?: (socket: WebSocket<Data>, code: number, reason: string) => unknown;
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

/** Tells the engine which sessions are open. */
export interface SessionLifecycle {
  readonly opened: (session: WebSocketSession) => void;
  readonly closed: (session: WebSocketSession) => void;
}

export interface SessionOptions {
  /** The route pattern, for logs. */
  readonly route: string;
  readonly handlers: WebSocketHandlers<unknown>;
  readonly reply: UpgradeReply;
  readonly injector: Injector;
  readonly logger: Logger;
  readonly lifecycle: SessionLifecycle;
  /** Releases the request's providers once the connection ends. */
  readonly release?: (() => void) | undefined;
}

/** One accepted WebSocket connection. */
export class WebSocketSession {
  readonly id = randomHex(8);
  private socket: WebSocketFacade | undefined;
  private ended = false;

  readonly route: string;
  private readonly handlers: WebSocketHandlers<unknown>;
  private readonly reply: UpgradeReply;
  private readonly injector: Injector;
  private readonly logger: Logger;
  private readonly lifecycle: SessionLifecycle;
  private readonly release: (() => void) | undefined;

  constructor(options: SessionOptions) {
    this.route = options.route;
    this.handlers = options.handlers;
    this.reply = options.reply;
    this.injector = options.injector;
    this.logger = options.logger;
    this.lifecycle = options.lifecycle;
    this.release = options.release;
  }

  /** Called by the transport once the handshake completes. */
  opened(transport: TransportSocket): void {
    this.socket = new WebSocketFacade(this.id, this.reply.data, transport);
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
      socket: WebSocket,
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

class WebSocketFacade implements WebSocket {
  closed: boolean | 'reported' = false;

  constructor(
    readonly id: string,
    readonly data: unknown,
    private readonly transport: TransportSocket,
  ) {}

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

  subscribe(topic: string): void {
    if (this.closed === false) {
      this.transport.subscribe(topic);
    }
  }

  unsubscribe(topic: string): void {
    if (this.closed === false) {
      this.transport.unsubscribe(topic);
    }
  }

  publish(topic: string, message: string | Uint8Array): void {
    if (this.closed === false) {
      this.transport.publish(topic, message);
    }
  }
}
