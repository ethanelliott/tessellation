import { Backoff, type ReconnectOptions } from './reconnect.js';

/** Why a connection from `connect()` closed. */
export interface SocketClosed {
  /** The WebSocket close code; 1006 when the connection dropped or was refused. */
  readonly code: number;
  readonly reason: string;
  /** Whether it connects again. */
  readonly reconnecting: boolean;
}

/** What to do as a connection from `connect()` opens, receives and closes. */
export interface SocketHandlers<Received, Sent> {
  /** Called each time it connects, after a drop too: the place to catch up on what was missed. */
  open?: (socket: ClientSocket<Sent>) => unknown;
  message?: (message: Received, socket: ClientSocket<Sent>) => unknown;
  close?: (closed: SocketClosed) => unknown;
}

export interface SocketOptions {
  /** Subprotocols to offer. */
  protocols?: readonly string[];
  /** Whether to connect again when the connection drops, and how soon. Defaults to true. */
  reconnect?: boolean | ReconnectOptions;
  /** Closes the connection when aborted. */
  signal?: AbortSignal;
}

const OPEN = 1;
const NORMAL = 1000;
const FINAL: ReadonlySet<number> = new Set([
  NORMAL,
  1002,
  1003,
  1007,
  1008,
  1009,
  1010,
]);
const FIRST_APPLICATION_CODE = 4000;

/** A WebSocket that connects again when it drops, from `connect()` of a client. */
export class ClientSocket<Sent> {
  private readonly backoff: Backoff;
  private socket: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ended = false;

  constructor(
    private readonly dial: () => WebSocket,
    private readonly options: SocketHandlers<unknown, Sent> & SocketOptions,
  ) {
    const { reconnect, signal } = options;
    this.backoff = new Backoff(typeof reconnect === 'object' ? reconnect : {});
    if (signal?.aborted === true) {
      this.ended = true;
      return;
    }
    signal?.addEventListener('abort', this.stop, { once: true });
    this.connect();
  }

  /** Whether it is connected at the moment. */
  get connected(): boolean {
    return this.socket?.readyState === OPEN;
  }

  /** Sends a message, or returns false and drops it while not connected. */
  send(message: Sent): boolean {
    if (this.socket?.readyState !== OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /** Closes the connection for good. */
  close(code = NORMAL, reason = ''): void {
    if (this.ended) {
      return;
    }
    this.end();
    this.socket?.close(code, reason);
  }

  private readonly stop = (): void => this.close();

  private end(): void {
    this.ended = true;
    clearTimeout(this.timer);
    this.options.signal?.removeEventListener('abort', this.stop);
  }

  private connect(): void {
    const socket = this.dial();
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('open', () => {
      this.backoff.connected();
      this.options.open?.(this);
    });
    socket.addEventListener('message', ({ data }: { data: unknown }) => {
      this.backoff.received();
      this.options.message?.(parse(data), this);
    });
    socket.addEventListener('close', ({ code, reason }) => {
      this.closed(code, reason);
    });
  }

  private closed(code: number, reason: string): void {
    this.socket = undefined;
    const reconnecting =
      !this.ended &&
      this.options.reconnect !== false &&
      !FINAL.has(code) &&
      code < FIRST_APPLICATION_CODE;
    if (reconnecting) {
      this.timer = setTimeout(() => this.connect(), this.backoff.next());
    } else {
      this.end();
    }
    this.options.close?.({ code, reason, reconnecting });
  }
}

function parse(data: unknown): unknown {
  return JSON.parse(
    data instanceof ArrayBuffer ? new TextDecoder().decode(data) : String(data),
  );
}

export function socketUrl(url: string): string {
  const page: unknown = Reflect.get(globalThis, 'location');
  const base =
    typeof page === 'object' && page !== null && 'href' in page
      ? String(page.href)
      : undefined;
  const { href } = new URL(url, base);
  return href.replace(/^http/, 'ws');
}
