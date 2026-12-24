import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Logger } from '../logging/logger.js';
import type { HealthServerResponse } from './health-server.js';

export class ProbeListener {
  private server: Server | undefined;

  constructor(
    private readonly answer: (
      path: string,
    ) => Promise<HealthServerResponse | undefined>,
    private readonly log: Logger,
  ) {}

  get address(): AddressInfo | null {
    const address = this.server?.address();
    return typeof address === 'object' && address !== null ? address : null;
  }

  async listen({
    port,
    host,
  }: {
    readonly port: number;
    readonly host?: string | undefined;
  }): Promise<void> {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        this.log.error('Health request failed', { err: error });
        if (!response.headersSent) {
          response.writeHead(500);
        }
        response.end();
      });
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    const { server } = this;
    if (server === undefined) {
      return;
    }
    this.server = undefined;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const answer =
      request.method === 'GET' || request.method === 'HEAD'
        ? await this.answer(pathname)
        : undefined;
    if (answer === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(answer.status, {
      'content-type': answer.contentType,
      'cache-control': 'no-store',
    });
    response.end(request.method === 'HEAD' ? undefined : answer.body);
  }
}
