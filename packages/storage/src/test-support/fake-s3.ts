import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { buffer } from 'node:stream/consumers';

import {
  presignedUrl,
  type S3Credentials,
  signedHeaders,
} from '../lib/s3/signature.js';
import { escapeXml } from '../lib/s3/xml.js';

interface StoredObject {
  readonly content: Buffer;
  readonly type: string;
}

interface Received {
  readonly method: string;
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
}

export interface Answer {
  readonly status: number;
  readonly body?: string | Buffer;
  readonly headers?: Record<string, string>;
}

const PAGE = 2;
const BUCKET = '/files/';

export class FakeS3 {
  readonly objects = new Map<string, StoredObject>();
  readonly uploads = new Map<string, Map<number, Buffer>>();
  readonly requests: string[] = [];
  failures: ((
    request: Received,
  ) => Answer | undefined | Promise<Answer | undefined>)[] = [];
  credentials: S3Credentials = {
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  };
  private readonly server: Server = createServer((request, response) => {
    void this.answer(request, response);
  });

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('The fake S3 has no port.');
    }
    return `http://127.0.0.1:${address.port}`;
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  private async answer(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const { method = 'GET', url = '/', headers } = request;
    const received: Received = {
      method,
      url: new URL(url, `http://${headers.host}`),
      headers: Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name, String(value)]),
      ),
      body: await buffer(request),
    };
    this.requests.push(`${method} ${url}`);
    const failure = await this.failures.shift()?.(received);
    const { status, body, headers: sent } = failure ?? this.handle(received);
    response.writeHead(status, sent);
    response.end(method === 'HEAD' ? undefined : body);
  }

  private handle(received: Received): Answer {
    if (!this.isSigned(received)) {
      return refused(403, 'SignatureDoesNotMatch');
    }
    const { method, url } = received;
    const key = decodeURIComponent(url.pathname.slice(BUCKET.length));
    if (url.searchParams.has('uploads') || url.searchParams.has('uploadId')) {
      return this.multipart(received, key);
    }
    switch (method) {
      case 'PUT':
        return this.put(received, key);
      case 'DELETE':
        this.objects.delete(key);
        return { status: 204 };
      default:
        return key === '' ? this.list(url) : this.get(received, key);
    }
  }

  private isSigned({ method, url, headers, body }: Received): boolean {
    const signature = url.searchParams.get('X-Amz-Signature');
    const date = headers['x-amz-date'] ?? url.searchParams.get('X-Amz-Date');
    const signer = {
      credentials: this.credentials,
      region: 'us-east-1',
      now: new Date(
        date.replace(/^(....)(..)(..T..)(..)(..Z)$/, '$1-$2-$3:$4:$5'),
      ),
    };
    const names = (
      url.searchParams.get('X-Amz-SignedHeaders') ??
      /SignedHeaders=([^,]+)/.exec(headers['authorization'] ?? '')?.[1] ??
      ''
    ).split(';');
    const signed = Object.fromEntries(
      names
        .filter((name) => name !== 'host' && !name.startsWith('x-amz-'))
        .map((name) => [name, headers[name] ?? '']),
    );
    if (signature === null) {
      const again = signedHeaders(
        { method, url, headers: signed },
        body,
        signer,
      );
      return again['authorization'] === headers['authorization'];
    }
    const plain = new URL(url);
    plain.search = url.search
      .slice(1)
      .split('&')
      .filter((part) => !part.startsWith('X-Amz-'))
      .join('&');
    const expires = Number(url.searchParams.get('X-Amz-Expires'));
    const again = presignedUrl(
      { method, url: plain, headers: signed },
      expires,
      signer,
    );
    return again.searchParams.get('X-Amz-Signature') === signature;
  }

  private put({ headers, body }: Received, key: string): Answer {
    this.objects.set(key, {
      content: body,
      type: headers['content-type'] ?? 'binary/octet-stream',
    });
    return { status: 200, headers: { etag: '"tag"' } };
  }

  private get({ headers, url }: Received, key: string): Answer {
    const object = this.objects.get(key);
    if (object === undefined) {
      return refused(404, 'NoSuchKey');
    }
    const { content, type } = object;
    const about = {
      'content-type': type,
      'last-modified': new Date().toUTCString(),
      etag: `"${content.length}"`,
      'content-disposition':
        url.searchParams.get('response-content-disposition') ?? 'inline',
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(headers['range'] ?? '');
    if (range === null) {
      return {
        status: 200,
        body: content,
        headers: { ...about, 'content-length': String(content.length) },
      };
    }
    const start = Number(range[1]);
    if (start >= content.length) {
      return refused(416, 'InvalidRange');
    }
    const part = content.subarray(
      start,
      range[2] === '' ? undefined : Number(range[2]) + 1,
    );
    return {
      status: 206,
      body: part,
      headers: {
        ...about,
        'content-range': `bytes ${start}-${start + part.length - 1}/${content.length}`,
      },
    };
  }

  private list(url: URL): Answer {
    const prefix = url.searchParams.get('prefix') ?? '';
    const start = Number(url.searchParams.get('continuation-token') ?? 0);
    const keys = [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .sort();
    const entries = keys
      .slice(start, start + PAGE)
      .map(
        (key) =>
          `<Contents><Key>${escapeXml(key)}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><Size>${this.objects.get(key)?.content.length}</Size></Contents>`,
      );
    const next =
      start + PAGE < keys.length
        ? `<NextContinuationToken>${start + PAGE}</NextContinuationToken>`
        : '';
    return {
      status: 200,
      body: `<ListBucketResult>${next}${entries.join('')}</ListBucketResult>`,
    };
  }

  private multipart({ method, url, body }: Received, key: string): Answer {
    if (url.searchParams.has('uploads')) {
      this.uploads.set(key, new Map());
      return { status: 200, body: `<UploadId>${key}</UploadId>` };
    }
    const id = url.searchParams.get('uploadId') ?? '';
    const parts = this.uploads.get(id);
    if (parts === undefined) {
      return refused(404, 'NoSuchUpload');
    }
    if (method === 'PUT') {
      const number = Number(url.searchParams.get('partNumber'));
      parts.set(number, body);
      return { status: 200, headers: { etag: `"${number}"` } };
    }
    this.uploads.delete(id);
    if (method === 'POST') {
      const order = [...body.toString().matchAll(/<PartNumber>(\d+)</g)];
      const content = order.map(([, part]) => parts.get(Number(part)));
      this.objects.set(key, {
        content: Buffer.concat(content.filter((part) => part !== undefined)),
        type: 'multipart',
      });
      return { status: 200, body: '<CompleteMultipartUploadResult/>' };
    }
    return { status: 204 };
  }
}

export function refused(status: number, code: string): Answer {
  return {
    status,
    body: `<Error><Code>${code}</Code><Message>No &amp; never.</Message></Error>`,
  };
}
