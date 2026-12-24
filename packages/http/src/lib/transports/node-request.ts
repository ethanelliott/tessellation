import type { IncomingHttpHeaders } from 'node:http';
import type { ServerHttp2Stream } from 'node:http2';
import type { Readable } from 'node:stream';

import { HttpRequest } from '../request.js';
import {
  BodyQueue,
  bodyTooLarge,
  clientDisconnected,
  EMPTY_BODY,
} from './transport.js';

export interface RawRequest extends Readable {
  readonly method?: string | undefined;
  readonly url?: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly socket: { readonly remoteAddress?: string | undefined };
  readonly stream?: ServerHttp2Stream;
}

export class NodeRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly queryString: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  closeConnection = false;
  private readonly hasBody: boolean;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private streamed = false;

  constructor(private readonly raw: RawRequest) {
    super();
    const url = raw.url ?? '/';
    const queryStart = url.indexOf('?');
    this.method = raw.method ?? 'GET';
    this.path = queryStart === -1 ? url : url.slice(0, queryStart);
    this.queryString = queryStart === -1 ? '' : url.slice(queryStart + 1);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Node joins repeated request headers into one string; only set-cookie, a response header, is an array.
    this.headers = plainHeaders(raw.headers) as Record<
      string,
      string | undefined
    >;
    this.hasBody = hasBody(raw);
  }

  get remoteAddress(): string {
    return this.raw.socket.remoteAddress ?? '';
  }

  body(): Promise<Uint8Array> {
    if (this.streamed) {
      return Promise.reject(
        new Error('This request body is streamed: read it from the upload.'),
      );
    }
    this.bodyPromise ??= this.readBody();
    return this.bodyPromise;
  }

  override stream(): AsyncIterable<Uint8Array> {
    if (this.bodyPromise !== undefined) {
      return super.stream();
    }
    this.streamed = true;
    const { raw, bodyLimit: limit } = this;
    const queue = new BodyQueue(limit, {
      pause: () => raw.pause(),
      resume: () => raw.resume(),
    });
    const declared = Number(raw.headers['content-length'] ?? Number.NaN);
    if (!this.hasBody) {
      queue.end();
      return queue;
    }
    this.closeConnection = true;
    if (declared > limit) {
      queue.fail(bodyTooLarge(limit));
      return queue;
    }
    if (raw.destroyed) {
      queue.fail(clientDisconnected());
      return queue;
    }

    raw.on('data', (chunk: Buffer) => {
      if (!queue.push(chunk)) {
        raw.pause();
      }
    });
    raw.on('end', () => {
      if (!queue.failed) {
        this.closeConnection = false;
      }
      queue.end();
    });
    raw.on('error', () => queue.fail(clientDisconnected()));
    raw.on('close', () => queue.fail(clientDisconnected()));
    return queue;
  }

  private readBody(): Promise<Uint8Array> {
    const { raw, bodyLimit } = this;
    const declared = Number(raw.headers['content-length'] ?? Number.NaN);

    if (declared > bodyLimit) {
      this.closeConnection = true;
      return Promise.reject(bodyTooLarge(bodyLimit));
    }
    if (!this.hasBody) {
      return Promise.resolve(EMPTY_BODY);
    }
    if (raw.destroyed) {
      return Promise.reject(clientDisconnected());
    }

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let rejected = false;

      raw.on('data', (chunk: Buffer) => {
        if (rejected) {
          return;
        }
        size += chunk.byteLength;
        if (size > bodyLimit) {
          rejected = true;
          this.closeConnection = true;
          chunks.length = 0;
          reject(bodyTooLarge(bodyLimit));
          return;
        }
        chunks.push(chunk);
      });
      raw.on('end', () => {
        if (!rejected) {
          resolve(
            chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size),
          );
        }
      });
      raw.on('error', () => reject(clientDisconnected()));
      raw.on('close', () => reject(clientDisconnected()));
    });
  }
}

function hasBody({ headers, stream }: RawRequest): boolean {
  const declared = headers['content-length'];
  if (declared !== undefined) {
    return Number(declared) !== 0;
  }
  return stream === undefined
    ? headers['transfer-encoding'] !== undefined
    : !stream.endAfterHeaders;
}

function plainHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const authority = headers[':authority'];
  if (authority === undefined && headers[':method'] === undefined) {
    return headers;
  }
  const plain: IncomingHttpHeaders = {};
  for (const name of Object.keys(headers)) {
    if (!name.startsWith(':')) {
      plain[name] = headers[name];
    }
  }
  if (typeof authority === 'string') {
    plain.host ??= authority;
  }
  return plain;
}
