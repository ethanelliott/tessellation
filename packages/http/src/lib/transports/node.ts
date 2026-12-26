import cluster from 'node:cluster';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {
  createSecureServer,
  Http2ServerRequest,
  Http2ServerResponse,
} from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import type {
  AddressInfo,
  ListenOptions,
  Server as NetServer,
  Socket,
} from 'node:net';

import type { Certificate } from './certificate.js';
import { Http2Connections } from './http2-connections.js';
import { Http2Sink, limitReceiving } from './http2-exchange.js';
import { NodeRequest } from './node-request.js';
import { NodeSink } from './node-sink.js';
import { NodeWebSockets } from './node-websocket.js';
import { RequestLimit } from './request-limit.js';
import type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
} from './transport.js';

const MAX_CONCURRENT = 256;
const MAX_CANCELLED = 256;
const FLUSH_GRACE = 500;

type AnyServer = NetServer & {
  keepAliveTimeout?: number;
  headersTimeout?: number;
  requestTimeout?: number;
  closeIdleConnections?: () => void;
  setSecureContext?: (certificate: Certificate) => void;
};

/** A transport on Node's built-in `node:http` server, or `node:http2` over TLS. No native code. */
export const nodeTransport: Transport = {
  name: 'node',

  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer> {
    const server = createAnyServer(options, handler);
    applyTimeouts(server, options);
    const webSockets = new NodeWebSockets(options.websocket);
    server.on(
      'upgrade',
      (raw: IncomingMessage, socket: Socket, head: Buffer) => {
        socket.on('error', () => socket.destroy());
        const request = new NodeRequest(raw);
        handler(request, webSockets.sink({ raw, socket, head }));
      },
    );
    const sockets = trackSockets(server);

    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenOptions(options), () => {
        server.off('error', reject);
        const port = boundPort(server.address(), options.port);
        resolve(listening({ server, webSockets, sockets, port }));
      });
    });
  },
};

function listenOptions({ port, host }: TransportOptions): ListenOptions {
  const ownSocket =
    cluster.isWorker && process.platform === 'linux' && port !== 0;
  return ownSocket
    ? { port, host, exclusive: true, reusePort: true }
    : { port, host };
}

function createAnyServer(
  options: TransportOptions,
  handler: RequestHandler,
): AnyServer {
  const { tls } = options;
  const answer = http1Listener(options, handler);
  if (tls === undefined) {
    return createServer(answer);
  }
  return tls.http2
    ? createHttp2Server(tls.certificate, options, handler)
    : createHttpsServer(tls.certificate, answer);
}

type Http1Listener = (
  raw: IncomingMessage | Http2ServerRequest,
  response: ServerResponse | Http2ServerResponse,
) => void;

function http1Listener(
  { sendTimeout }: TransportOptions,
  handler: RequestHandler,
): Http1Listener {
  const limit = new RequestLimit(MAX_CONCURRENT);
  return (raw, response) => {
    if (limit.admits(raw.socket, response)) {
      const request = new NodeRequest(raw);
      handler(request, new NodeSink(request, response, sendTimeout));
    }
  };
}

function createHttp2Server(
  certificate: Certificate,
  options: TransportOptions,
  handler: RequestHandler,
): AnyServer {
  const { keepAliveTimeout, receiveTimeout, sendTimeout } = options;
  const answerHttp1 = http1Listener(options, handler);
  const limit = new RequestLimit(MAX_CONCURRENT + MAX_CANCELLED);
  const server = createSecureServer(
    {
      ...certificate,
      allowHTTP1: true,
      settings: { maxConcurrentStreams: MAX_CONCURRENT },
    },
    (raw, response) => {
      if (
        raw instanceof Http2ServerRequest &&
        response instanceof Http2ServerResponse
      ) {
        const { stream } = raw;
        if (
          stream.session !== undefined &&
          limit.admits(stream.session, stream)
        ) {
          const request = new NodeRequest(raw);
          limitReceiving(stream, receiveTimeout);
          handler(request, new Http2Sink(request, stream, sending));
        }
      } else {
        answerHttp1(raw, response);
      }
    },
  );
  const sending = {
    timeout: sendTimeout,
    connections: new Http2Connections(server),
  };
  server.on('session', (session) => {
    session.setTimeout(keepAliveTimeout, () => session.close());
  });
  return server;
}

function applyTimeouts(server: AnyServer, options: TransportOptions): void {
  server.keepAliveTimeout = options.keepAliveTimeout;
  server.headersTimeout = Math.max(
    options.headersTimeout,
    options.keepAliveTimeout + 1000,
  );
  server.requestTimeout =
    options.receiveTimeout > 0
      ? Math.max(options.receiveTimeout, server.headersTimeout)
      : 0;
}

function trackSockets(server: AnyServer): ReadonlySet<Socket> {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return sockets;
}

interface Running {
  readonly server: AnyServer;
  readonly webSockets: NodeWebSockets;
  readonly sockets: ReadonlySet<Socket>;
  readonly port: number;
}

function listening({
  server,
  webSockets,
  sockets,
  port,
}: Running): ListeningServer {
  return {
    port,
    replaceCertificate: (certificate) => server.setSecureContext?.(certificate),
    stopAccepting() {
      server.close();
      server.closeIdleConnections?.();
    },
    close() {
      webSockets.close();
      const destroy = (): void => {
        for (const socket of sockets) {
          socket.destroy();
        }
      };
      return new Promise<void>((done) => {
        const timer = setTimeout(destroy, FLUSH_GRACE);
        server.close(() => {
          clearTimeout(timer);
          done();
        });
        if (server.setSecureContext === undefined) {
          destroy();
        }
      });
    },
  };
}

function boundPort(
  address: AddressInfo | string | null,
  fallback: number,
): number {
  return typeof address === 'object' && address !== null
    ? address.port
    : fallback;
}
