import { hash } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

import {
  bytesIn,
  chunksOf,
  type FileContent,
  type FileInfo,
  type GetOptions,
  type ListedFile,
  type StorageBackend,
  StoredFile,
} from './files.js';
import { byKey, noSignedUrls } from './local-backend.js';

interface Entry {
  readonly info: FileInfo;
  readonly content: Buffer;
}

export class MemoryBackend implements StorageBackend {
  private readonly entries = new Map<string, Entry>();
  readonly signedUrl = noSignedUrls('memory');

  async put(
    key: string,
    source: FileContent,
    contentType: string,
  ): Promise<void> {
    const content = await buffer(chunksOf(source));
    const info = {
      key,
      size: content.length,
      lastModified: new Date(),
      contentType,
      etag: hash('sha256', content),
    };
    this.entries.set(key, { info, content });
  }

  get(key: string, options: GetOptions): Promise<StoredFile | undefined> {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(undefined);
    }
    const { info, content } = entry;
    const { start, end } = bytesIn(options, info.size) ?? {
      start: 0,
      end: info.size,
    };
    return Promise.resolve(
      new StoredFile(info, chunksOf(content.subarray(start, end + 1))),
    );
  }

  stat(key: string): Promise<FileInfo | undefined> {
    return Promise.resolve(this.entries.get(key)?.info);
  }

  delete(key: string): Promise<void> {
    this.entries.delete(key);
    return Promise.resolve();
  }

  list(prefix: string): AsyncIterable<ListedFile> {
    const files = [...this.entries.values()].map(({ info }) => info);
    return Readable.from(
      files.filter(({ key }) => key.startsWith(prefix)).sort(byKey),
    );
  }
}
