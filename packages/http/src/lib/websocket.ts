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
  /** Sends a text (string) or binary message. False if the socket is closed or backed up. */
  send(message: string | Uint8Array): boolean;
  close(code?: number, reason?: string): void;
  /** Receives messages published to `topic`. */
  subscribe(topic: string): void;
  unsubscribe(topic: string): void;
  /** Sends to every other subscriber of `topic`. */
  publish(topic: string, message: string | Uint8Array): void;
}

/** What a transport provides for one upgraded connection. */
export interface TransportSocket {
  readonly remoteAddress: string;
  send(message: string | Uint8Array): boolean;
  close(code?: number, reason?: string): void;
  subscribe(topic: string): void;
  unsubscribe(topic: string): void;
  publish(topic: string, message: string | Uint8Array): void;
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

/** Captures the current async context (principal, log fields, span, ...). */
export function captureContext(): <R>(fn: () => R) => R {
  return AsyncLocalStorage.snapshot();
}

/**
 * One accepted connection: runs its handlers in the upgrade request's async
 * context and the application's injection context, and reports errors.
 */
export class WebSocketSession {
  readonly id = randomHex(8);
  private socket: WebSocketFacade | undefined;

  constructor(
    readonly route: string,
    private readonly handlers: WebSocketHandlers<unknown>,
    private readonly reply: UpgradeReply,
    private readonly injector: Injector,
    private readonly logger: Logger,
    private readonly lifecycle: {
      opened(session: WebSocketSession): void;
      closed(session: WebSocketSession): void;
    },
  ) {}

  /** Called by the transport once the handshake is complete. */
  opened(transport: TransportSocket): void {
    this.socket = new WebSocketFacade(this.id, this.reply.data, transport);
    this.lifecycle.opened(this);
    this.call('open', (handlers, socket) => handlers.open?.(socket));
  }

  received(message: string | Uint8Array): void {
    this.call('message', (handlers, socket) =>
      handlers.message?.(socket, message),
    );
  }

  closed(code: number, reason: string): void {
    if (this.socket === undefined) {
      return;
    }
    this.socket.closed = true;
    this.lifecycle.closed(this);
    this.call('close', (handlers, socket) =>
      handlers.close?.(socket, code, reason),
    );
  }

  /** Closes the connection, such as on shutdown. */
  close(code: number, reason: string): void {
    this.socket?.close(code, reason);
  }

  private call(
    event: string,
    invoke: (
      handlers: WebSocketHandlers<unknown>,
      socket: WebSocket,
    ) => unknown,
  ): void {
    const socket = this.socket;
    if (socket === undefined) {
      return;
    }
    this.reply.snapshot(() => {
      let result: unknown;
      try {
        result = runInInjectionContext(this.injector, () =>
          invoke(this.handlers, socket),
        );
      } catch (error) {
        this.fail(event, error);
        return;
      }
      if (result instanceof Promise) {
        result.catch((error: unknown) => this.fail(event, error));
      }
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
  closed = false;

  constructor(
    readonly id: string,
    readonly data: unknown,
    private readonly transport: TransportSocket,
  ) {}

  get remoteAddress(): string {
    return this.transport.remoteAddress;
  }

  send(message: string | Uint8Array): boolean {
    return !this.closed && this.transport.send(message);
  }

  close(code = 1000, reason = ''): void {
    if (!this.closed) {
      this.closed = true;
      this.transport.close(code, reason);
    }
  }

  subscribe(topic: string): void {
    if (!this.closed) this.transport.subscribe(topic);
  }

  unsubscribe(topic: string): void {
    if (!this.closed) this.transport.unsubscribe(topic);
  }

  publish(topic: string, message: string | Uint8Array): void {
    if (!this.closed) this.transport.publish(topic, message);
  }
}
