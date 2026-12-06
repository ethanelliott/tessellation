import type {
  App,
  HttpResponse,
  TemplatedApp,
  us_listen_socket,
  us_listen_socket_close,
  us_socket_local_port,
  HttpRequest as UwsHttpRequest,
  WebSocket,
  WebSocketBehavior,
} from 'uWebSockets.js';

import type { TransportSocket, WebSocketSession } from '../websocket.js';
import type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
} from './transport.js';
import { exchange, textDecoder } from './uws-http.js';

/** The parts of the uWS module the transport uses. */
interface UwsModule {
  readonly App: typeof App;
  readonly us_listen_socket_close: typeof us_listen_socket_close;
  readonly us_socket_local_port: typeof us_socket_local_port;
}

/** What uWS keeps for each WebSocket connection. */
interface SocketState {
  readonly session: WebSocketSession;
  closed: boolean;
}

/**
 * A transport on uWebSockets.js: native networking and HTTP parsing, much
 * faster than `node:http`. Throws if the native module cannot be loaded on
 * this platform or Node version.
 */
export async function uwsTransport(): Promise<Transport> {
  const uws: UwsModule = await import('uWebSockets.js');

  return {
    name: 'uws',

    listen(
      options: TransportOptions,
      handler: RequestHandler,
    ): Promise<ListeningServer> {
      const app = uws.App();
      app.ws<SocketState>('/*', webSocketBehavior(options, handler));
      app.any('/*', (response, request) => {
        const sink = exchange(request, response, options.bodyLimit);
        handler(sink.request, sink);
        sink.request.begin();
      });
      return listen(uws, app, options);
    },
  };
}

function webSocketBehavior(
  options: TransportOptions,
  handler: RequestHandler,
): WebSocketBehavior<SocketState> {
  const { maxPayload, idleTimeout } = options.websocket;
  return {
    maxPayloadLength: maxPayload,
    idleTimeout:
      idleTimeout > 0 ? Math.max(8, Math.round(idleTimeout / 1000)) : 0,
    sendPingsAutomatically: true,
    upgrade: (response, request, context) => {
      upgrade({ response, request, context }, options, handler);
    },
    open: (ws) => {
      ws.getUserData().session.opened(socketFacade(ws));
    },
    message: (ws, message, isBinary) => {
      ws.getUserData().session.received(
        isBinary
          ? new Uint8Array(message.slice(0))
          : textDecoder.decode(message),
      );
    },
    close: (ws, code, message) => {
      const state = ws.getUserData();
      state.closed = true;
      state.session.closed(code, textDecoder.decode(message));
    },
  };
}

/** An upgrade request, as uWS hands it over. */
interface UpgradeRequest {
  readonly response: HttpResponse;
  readonly request: UwsHttpRequest;
  readonly context: Parameters<HttpResponse['upgrade']>[4];
}

/** Lets the engine accept or refuse an upgrade request. */
function upgrade(
  { response, request, context }: UpgradeRequest,
  options: TransportOptions,
  handler: RequestHandler,
): void {
  const sink = exchange(request, response, options.bodyLimit);
  const { headers } = sink.request;
  sink.upgrade = (session) => {
    if (sink.aborted) {
      session.abandon();
      return;
    }
    response.cork(() =>
      response.upgrade<SocketState>(
        { session, closed: false },
        headers['sec-websocket-key'] ?? '',
        headers['sec-websocket-protocol']?.split(',')[0]?.trim() ?? '',
        headers['sec-websocket-extensions'] ?? '',
        context,
      ),
    );
  };
  handler(sink.request, sink);
  sink.request.begin();
}

/** The socket a session sees. Calls after the connection closes do nothing. */
function socketFacade(ws: WebSocket<SocketState>): TransportSocket {
  const state = ws.getUserData();
  return {
    remoteAddress: textDecoder.decode(ws.getRemoteAddressAsText()),
    send: (message) =>
      !state.closed && ws.send(message, typeof message !== 'string') !== 2,
    close: (code, reason) => {
      if (!state.closed) {
        ws.end(code, reason);
      }
    },
    subscribe: (topic) => {
      if (!state.closed) {
        ws.subscribe(topic);
      }
    },
    unsubscribe: (topic) => {
      if (!state.closed) {
        ws.unsubscribe(topic);
      }
    },
    publish: (topic, message) => {
      if (!state.closed) {
        ws.publish(topic, message, typeof message !== 'string');
      }
    },
  };
}

function listen(
  uws: UwsModule,
  app: TemplatedApp,
  options: TransportOptions,
): Promise<ListeningServer> {
  return new Promise((resolve, reject) => {
    const onListen = (socket: us_listen_socket | false): void => {
      if (socket === false) {
        app.close();
        reject(new Error(`Could not listen on port ${options.port}.`));
        return;
      }
      resolve(listening(uws, app, socket));
    };
    if (options.host === undefined) {
      app.listen(options.port, onListen);
    } else {
      app.listen(options.host, options.port, onListen);
    }
  });
}

function listening(
  uws: UwsModule,
  app: TemplatedApp,
  socket: us_listen_socket,
): ListeningServer {
  const state: { socket: us_listen_socket | undefined } = { socket };
  const stopAccepting = (): void => {
    if (state.socket !== undefined) {
      uws.us_listen_socket_close(state.socket);
      state.socket = undefined;
    }
  };
  return {
    port: uws.us_socket_local_port(socket),
    stopAccepting,
    close() {
      stopAccepting();
      app.close();
      return Promise.resolve();
    },
    publish(topic, message) {
      app.publish(topic, message, typeof message !== 'string');
    },
  };
}
