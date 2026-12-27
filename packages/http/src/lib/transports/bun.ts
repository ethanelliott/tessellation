import cluster from 'node:cluster';

import type { TransportSocket } from '../websocket.js';
import { BunSink } from './bun-http.js';
import {
  bunRuntime,
  type BunServeOptions,
  type BunServer,
  type BunWebSocket,
} from './bun-server.js';
import type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
  TransportTls,
} from './transport.js';

const MAX_IDLE_SECONDS = 255;
const MAX_SOCKET_IDLE_SECONDS = 960;
const MIN_SOCKET_IDLE_SECONDS = 8;

/** A transport on `Bun.serve`, the native server of Bun. Rejects on any other runtime. */
export const bunTransport: Transport = {
  name: 'bun',

  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer> {
    return new Promise((resolve) => {
      resolve(listening(bunRuntime().serve(serveOptions(options, handler))));
    });
  },
};

function serveOptions(
  options: TransportOptions,
  handler: RequestHandler,
): BunServeOptions {
  const { port, host, tls } = options;
  const limits = {
    idleSeconds: idleSeconds(options.keepAliveTimeout),
    sendSeconds: idleSeconds(options.sendTimeout),
    receiveTimeout: options.receiveTimeout,
  };
  return {
    port,
    ...(host === undefined ? {} : { hostname: host }),
    ...(tls === undefined ? {} : { tls: certificate(tls) }),
    reusePort: cluster.isWorker && port !== 0,
    development: false,
    idleTimeout: limits.idleSeconds,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    fetch(raw, server) {
      const sink = new BunSink(raw, server, limits);
      handler(sink.request, sink);
      return sink.returned();
    },
    websocket: webSocketOptions(options.websocket),
  };
}

function idleSeconds(ms: number): number {
  return Math.min(MAX_IDLE_SECONDS, Math.ceil(ms / 1000));
}

function certificate({
  certificate: { cert, key, passphrase },
}: TransportTls): NonNullable<BunServeOptions['tls']> {
  return { cert, key, ...(passphrase === undefined ? {} : { passphrase }) };
}

function webSocketOptions({
  maxPayload,
  maxBackpressure,
  idleTimeout,
}: TransportOptions['websocket']): BunServeOptions['websocket'] {
  return {
    maxPayloadLength: maxPayload,
    backpressureLimit: maxBackpressure,
    idleTimeout: socketIdleSeconds(idleTimeout),
    sendPings: true,
    open(socket) {
      socket.data.session.opened(socketFacade(socket, maxBackpressure));
    },
    message(socket, message) {
      socket.data.session.received(
        typeof message === 'string' ? message : new Uint8Array(message),
      );
    },
    close({ data }, code, reason) {
      data.closed = true;
      data.session.closed(code, reason);
    },
  };
}

function socketIdleSeconds(idleTimeout: number): number {
  return idleTimeout > 0
    ? Math.min(
        MAX_SOCKET_IDLE_SECONDS,
        Math.max(MIN_SOCKET_IDLE_SECONDS, Math.round(idleTimeout / 1000)),
      )
    : 0;
}

function socketFacade(
  socket: BunWebSocket,
  maxBackpressure: number,
): TransportSocket {
  const { data, remoteAddress } = socket;
  return {
    remoteAddress,
    send(message) {
      if (data.closed) {
        return false;
      }
      const sent = socket.send(message);
      return message.length === 0
        ? socket.getBufferedAmount() <= maxBackpressure
        : sent !== 0;
    },
    close(code, reason) {
      if (!data.closed) {
        socket.close(code, reason);
      }
    },
  };
}

function listening(server: BunServer): ListeningServer {
  return {
    port: server.port,
    stopAccepting() {
      void server.stop();
    },
    async close() {
      await server.stop(true);
    },
  };
}
