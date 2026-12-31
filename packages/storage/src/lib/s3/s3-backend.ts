import { currentSignal, uninterruptible } from '@tessellation/core';
import { untilAborted } from '@tessellation/core/integration';

import {
  chunksOf,
  type FileContent,
  type FileInfo,
  type GetOptions,
  type ListedFile,
  type SignedUrl,
  type StorageBackend,
  StoredFile,
} from '../files.js';
import { partsOf } from './parts.js';
import { refusal, type S3Client } from './s3-client.js';
import { StorageError } from './storage-error.js';
import { elements, escapeXml, textOf } from './xml.js';

const AT_ONCE = 4;

export class S3Backend implements StorageBackend {
  constructor(
    private readonly client: S3Client,
    private readonly prefix: string,
  ) {}

  async put(
    key: string,
    content: FileContent,
    contentType: string,
  ): Promise<void> {
    const name = this.prefix + key;
    const headers = { 'content-type': contentType };
    const parts = partsOf(chunksOf(content));
    const first = await parts.next();
    const second = await parts.next();
    if (second.done === true) {
      const body = first.done === true ? new Uint8Array() : first.value;
      await this.client.send({ method: 'PUT', key: name, headers, body });
      return;
    }
    const upload = new MultipartUpload(this.client, name);
    try {
      await upload.start(headers);
      await upload.add(first.done === true ? new Uint8Array() : first.value);
      await upload.add(second.value);
      for await (const part of parts) {
        await upload.add(part);
      }
      const tags = await upload.finished();
      await uninterruptible(() => upload.complete(tags));
    } catch (error) {
      const cleaning = uninterruptible(() => upload.abort());
      if (currentSignal()?.aborted !== true) {
        await cleaning;
      }
      throw error;
    }
  }

  async get(
    key: string,
    { range }: GetOptions,
  ): Promise<StoredFile | undefined> {
    const headers: Record<string, string> =
      range === undefined
        ? {}
        : { range: `bytes=${range.start}-${range.end ?? ''}` };
    const response = await this.find({ method: 'GET', key, headers });
    if (response === undefined) {
      return undefined;
    }
    return new StoredFile(
      describe(key, response),
      response.body ?? chunksOf(''),
    );
  }

  async stat(key: string): Promise<FileInfo | undefined> {
    const response = await this.find({ method: 'HEAD', key, headers: {} });
    return response === undefined ? undefined : describe(key, response);
  }

  async delete(key: string): Promise<void> {
    await this.client.send({ method: 'DELETE', key: this.prefix + key });
  }

  async *list(prefix: string): AsyncGenerator<ListedFile> {
    let token: string | undefined;
    do {
      const response = await this.client.send({
        method: 'GET',
        query: {
          'list-type': '2',
          prefix: this.prefix + prefix,
          ...(token === undefined ? {} : { 'continuation-token': token }),
        },
      });
      const xml = await response.text();
      for (const entry of elements(xml, 'Contents')) {
        yield {
          key: (textOf(entry, 'Key') ?? '').slice(this.prefix.length),
          size: Number(textOf(entry, 'Size')),
          lastModified: new Date(textOf(entry, 'LastModified') ?? 0),
        };
      }
      token = textOf(xml, 'NextContinuationToken');
    } while (token !== undefined);
  }

  signedUrl(
    key: string,
    { method, expiresIn, headers, query }: SignedUrl,
  ): Promise<string> {
    return this.client.presign(
      { method, key: this.prefix + key, headers, query },
      expiresIn,
    );
  }

  private async find(request: {
    method: string;
    key: string;
    headers: Record<string, string>;
  }): Promise<Response | undefined> {
    try {
      return await this.client.send({
        ...request,
        key: this.prefix + request.key,
      });
    } catch (error) {
      if (error instanceof StorageError) {
        if (error.status === 404 && error.code !== 'NoSuchBucket') {
          return undefined;
        }
        if (error.status === 416) {
          throw new RangeError('The file has no bytes in that range.', {
            cause: error,
          });
        }
      }
      throw error;
    }
  }
}

class MultipartUpload {
  private readonly tags: Promise<string>[] = [];
  private readonly running = new Set<Promise<string>>();
  private starting: Promise<void> | undefined;
  private id = '';

  constructor(
    private readonly client: S3Client,
    private readonly key: string,
  ) {}

  async start(headers: Record<string, string>): Promise<void> {
    const starting = uninterruptible(() => this.begin(headers));
    this.starting = starting;
    await untilAborted(() => starting, currentSignal());
  }

  async add(body: Uint8Array): Promise<void> {
    const partNumber = String(this.tags.length + 1);
    const sending = this.sendPart(partNumber, body);
    this.tags.push(sending);
    this.running.add(sending);
    void Promise.allSettled([sending]).then(() => {
      this.running.delete(sending);
    });
    if (this.running.size >= AT_ONCE) {
      await Promise.race(this.running);
    }
  }

  async finished(): Promise<readonly string[]> {
    return Promise.all(this.tags);
  }

  async complete(tags: readonly string[]): Promise<void> {
    const parts = tags.map(
      (tag, index) =>
        `<Part><PartNumber>${index + 1}</PartNumber><ETag>${escapeXml(tag)}</ETag></Part>`,
    );
    const response = await this.client.send({
      method: 'POST',
      key: this.key,
      query: { uploadId: this.id },
      body: Buffer.from(
        `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${parts.join('')}</CompleteMultipartUpload>`,
      ),
    });
    const xml = await response.text();
    if (xml.includes('<Error>')) {
      throw refusal(xml, response);
    }
  }

  async abort(): Promise<void> {
    await Promise.allSettled([this.starting, ...this.tags]);
    if (this.id === '') {
      return;
    }
    await Promise.allSettled([
      this.client.send({
        method: 'DELETE',
        key: this.key,
        query: { uploadId: this.id },
      }),
    ]);
  }

  private async begin(headers: Record<string, string>): Promise<void> {
    const response = await this.client.send({
      method: 'POST',
      key: this.key,
      query: { uploads: '' },
      headers,
    });
    this.id = textOf(await response.text(), 'UploadId') ?? '';
  }

  private async sendPart(
    partNumber: string,
    body: Uint8Array,
  ): Promise<string> {
    const response = await this.client.send({
      method: 'PUT',
      key: this.key,
      query: { partNumber, uploadId: this.id },
      body,
    });
    return response.headers.get('etag') ?? '';
  }
}

function describe(key: string, { headers }: Response): FileInfo {
  const whole = /\/(\d+)$/.exec(headers.get('content-range') ?? '')?.[1];
  return {
    key,
    size: Number(whole ?? headers.get('content-length')),
    lastModified: new Date(headers.get('last-modified') ?? 0),
    contentType: headers.get('content-type') ?? 'application/octet-stream',
    etag: (headers.get('etag') ?? '').replaceAll('"', ''),
  };
}
