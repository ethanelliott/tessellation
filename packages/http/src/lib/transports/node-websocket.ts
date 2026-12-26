import { type IncomingMessage, STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';

import { WebSocketServer, type WebSocket as WsSocket } from 'ws';

import type { OutgoingResponse, ResponseSink } from '../request.js';
import type { TransportSocket, WebSocketSession } from '../websocket.js';
import type { TransportOptions } from './transport.js';

export interface UpgradeRequest {
  readonly raw: IncomingMessage;
  readonly socket: Socket;
  readonly head: Buffer;
}

interface Heartbeat {
  readonly track: (ws: WsSocket) => void;
  readonly stop: () => void;
}

export class NodeWebSockets {
  private readonly server: WebSocketServer;
  private readonly protocols = new WeakMap<IncomingMessage, string>();
  private readonly heartbeat: Heartbeat | undefined;
  private readonly maxBackpressure: number;

  constructor(options: TransportOptions['websocket']) {
    this.server = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayload,
      handleProtocols: (_, request) => {
        const protocol = this.protocols.get(request) ?? '';
        return protocol === '' ? false : protocol;
      },
    });
    this.maxBackpressure = options.maxBackpressure;
    this.heartbeat = startHeartbeat(this.server, options.idleTimeout);
  }

  sink(upgrade: UpgradeRequest): ResponseSink {
    const sink = new UpgradeSink(upgrade.socket);
    sink.upgrade = (session) => {
      this.accept(session, upgrade);
    };
    return sink;
  }

  close(): void {
    this.heartbeat?.stop();
    for (const client of this.server.clients) {
      client.terminate();
    }
    this.server.close();
  }

  private accept(
    session: WebSocketSession,
    { raw, socket, head }: UpgradeRequest,
  ): void {
    socket.once('close', () => session.abandon());
    this.protocols.set(raw, session.protocol);
    this.server.handleUpgrade(raw, socket, head, (ws) => {
      this.opened(session, ws, socket.remoteAddress ?? '');
    });
  }

  private opened(
    session: WebSocketSession,
    ws: WsSocket,
    remoteAddress: string,
  ): void {
    ws.on('error', () => undefined);
    this.heartbeat?.track(ws);
    const transport = new NodeSocket(ws, remoteAddress, this.maxBackpressure);
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      session.received(isBinary ? new Uint8Array(data) : data.toString('utf8'));
    });
    ws.on('close', (code: number, reason: Buffer) => {
      session.closed(code, reason.toString('utf8'));
    });
    session.opened(transport);
  }
}

class UpgradeSink implements ResponseSink {
  upgrade?: (session: WebSocketSession) => void;

  constructor(private readonly socket: Socket) {}

  get aborted(): boolean {
    return this.socket.destroyed;
  }

  onAbort(handler: () => void): void {
    this.socket.once('close', handler);
  }

  send({ status, headers, body, cookies = [] }: OutgoingResponse): void {
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}`];
    for (const [name, value] of Object.entries({
      ...headers,
      connection: 'close',
    })) {
      lines.push(`${name}: ${value}`);
    }
    for (const cookie of cookies) {
      lines.push(`set-cookie: ${cookie}`);
    }
    lines.push(`content-length: ${bytes.byteLength}`, '', '');
    this.socket.end(Buffer.concat([Buffer.from(lines.join('\r\n')), bytes]));
  }
}

class NodeSocket implements TransportSocket {
  constructor(
    private readonly ws: WsSocket,
    readonly remoteAddress: string,
    private readonly maxBackpressure: number,
  ) {}

  send(message: string | Uint8Array): boolean {
    if (
      this.ws.readyState !== this.ws.OPEN ||
      this.ws.bufferedAmount > this.maxBackpressure
    ) {
      return false;
    }
    this.ws.send(message);
    return true;
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }

  pause(): void {
    this.ws.pause();
  }

  resume(): void {
    this.ws.resume();
  }
}

function startHeartbeat(
  sockets: WebSocketServer,
  idleTimeout: number,
): Heartbeat | undefined {
  if (Number.isNaN(idleTimeout) || idleTimeout <= 0) {
    return undefined;
  }
  const alive = new WeakSet<WsSocket>();
  const timer = setInterval(() => {
    for (const ws of sockets.clients) {
      if (ws.isPaused) {
        alive.add(ws);
        continue;
      }
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      if (ws.readyState === ws.OPEN) {
        ws.ping();
      }
    }
  }, idleTimeout / 2);
  timer.unref();

  return {
    track(ws) {
      alive.add(ws);
      const seen = (): void => {
        alive.add(ws);
      };
      ws.on('message', seen);
      ws.on('pong', seen);
      ws.on('ping', seen);
    },
    stop() {
      clearInterval(timer);
    },
  };
}
