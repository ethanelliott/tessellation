import type { OutgoingHttpHeaders } from 'node:http';
import type { Writable } from 'node:stream';

import type {
  OutgoingResponse,
  ResponseSink,
  ResponseStream,
} from '../request.js';
import type { NodeRequest } from './node-request.js';

export interface RawResponse extends Writable {
  readonly writeHead: (status: number, headers: OutgoingHttpHeaders) => unknown;
  readonly flushHeaders?: () => void;
  readonly setTimeout: (ms: number) => unknown;
}

export class NodeSink implements ResponseSink {
  constructor(
    private readonly request: NodeRequest,
    private readonly response: RawResponse,
    private readonly sendTimeout: number,
  ) {}

  get aborted(): boolean {
    return this.response.destroyed && !this.response.writableFinished;
  }

  onAbort(handler: () => void): void {
    this.response.once('close', () => {
      if (!this.response.writableFinished) {
        handler();
      }
    });
  }

  send({ status, headers, body, head, cookies = [] }: OutgoingResponse): void {
    const { response } = this;
    const outgoing: Record<string, string | string[]> = { ...headers };
    if (cookies.length > 0) {
      outgoing['set-cookie'] = withCookies(headers['set-cookie'], cookies);
    }

    if (body !== undefined) {
      outgoing['content-length'] = String(
        typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
      );
    } else if (status !== 204 && status !== 304 && !head) {
      outgoing['content-length'] = '0';
    }
    if (this.request.closeConnection) {
      outgoing['connection'] = 'close';
    }

    response.writeHead(status, outgoing);
    this.end(body);
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    const { response, sendTimeout } = this;
    const outgoing: Record<string, string | string[]> = { ...headers };
    if (cookies.length > 0) {
      outgoing['set-cookie'] = withCookies(headers['set-cookie'], cookies);
    }
    if (this.request.closeConnection) {
      outgoing['connection'] = 'close';
    }
    response.writeHead(status, outgoing);
    response.flushHeaders?.();

    return {
      write(chunk) {
        if (response.destroyed || response.write(chunk)) {
          return undefined;
        }
        response.setTimeout(sendTimeout);
        return new Promise((resolve) => {
          const done = (): void => {
            response.setTimeout(0);
            response.off('drain', done);
            response.off('close', done);
            resolve();
          };
          response.on('drain', done);
          response.on('close', done);
        });
      },
      end: () => {
        if (!response.destroyed) {
          this.end(undefined);
        }
      },
      destroy() {
        response.destroy();
      },
    };
  }

  private end(body: string | Uint8Array | undefined): void {
    const { response, sendTimeout } = this;
    response.end(body);
    if (!response.writableFinished) {
      response.setTimeout(sendTimeout);
      response.prependOnceListener('finish', () => response.setTimeout(0));
    }
  }
}

function withCookies(
  header: string | undefined,
  cookies: readonly string[],
): string[] {
  return header === undefined ? [...cookies] : [header, ...cookies];
}
