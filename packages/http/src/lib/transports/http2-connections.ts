import type { Http2SecureServer, Http2Session } from 'node:http2';
import type { Socket } from 'node:net';

export class Http2Connections {
  private readonly sockets = new WeakMap<Http2Session, Socket>();
  private readonly checked = new WeakSet<Http2Session>();
  private accepted: Socket | undefined;

  constructor(server: Http2SecureServer) {
    server.prependListener('secureConnection', (socket) => {
      this.accepted = socket;
    });
    server.on('session', (session) => {
      if (this.accepted !== undefined) {
        this.sockets.set(session, this.accepted);
        this.accepted = undefined;
      }
    });
  }

  closeUnlessAnswered(session: Http2Session, timeout: number): void {
    const socket = this.sockets.get(session);
    if (
      socket === undefined ||
      session.destroyed ||
      this.checked.has(session)
    ) {
      return;
    }
    this.checked.add(session);
    const timer = setTimeout(() => socket.destroy(), timeout);
    socket.once('close', () => clearTimeout(timer));
    session.ping((error) => {
      if (error === null) {
        clearTimeout(timer);
        this.checked.delete(session);
      }
    });
  }
}
