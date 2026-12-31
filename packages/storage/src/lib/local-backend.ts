import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { arriving } from './arriving.js';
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

export const RESERVED = '.tessellation';

export class LocalBackend implements StorageBackend {
  private readonly directory: string;
  private readonly reserved: string;
  readonly signedUrl = noSignedUrls('local');

  constructor(directory: string) {
    this.directory = resolve(directory);
    this.reserved = join(this.directory, RESERVED);
  }

  async put(
    key: string,
    content: FileContent,
    contentType: string,
  ): Promise<void> {
    const incoming = join(this.reserved, 'incoming', randomUUID());
    const digest = createHash('sha256');
    await mkdir(dirname(incoming), { recursive: true });
    try {
      await pipeline(
        chunksOf(content),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            digest.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(incoming),
      );
      const [file, about] = [this.path(key), this.detailsPath(key)];
      await mkdir(dirname(file), { recursive: true });
      await mkdir(dirname(about), { recursive: true });
      await writeFile(about, `${digest.digest('hex')} ${contentType}`);
      await rename(incoming, file);
    } finally {
      await rm(incoming, { force: true });
    }
  }

  async get(key: string, options: GetOptions): Promise<StoredFile | undefined> {
    const info = await this.stat(key);
    if (info === undefined) {
      return undefined;
    }
    const range = bytesIn(options, info.size);
    return new StoredFile(info, read(this.path(key), range));
  }

  async stat(key: string): Promise<FileInfo | undefined> {
    const found = await optional(stat(this.path(key)));
    if (found?.isFile() !== true) {
      return undefined;
    }
    const details = await optional(readFile(this.detailsPath(key), 'utf8'));
    const { size, mtime, mtimeMs } = found;
    const [etag = `${size}-${mtimeMs}`, ...type] = details?.split(' ') ?? [];
    return {
      key,
      size,
      lastModified: mtime,
      etag,
      contentType:
        type.length === 0 ? 'application/octet-stream' : type.join(' '),
    };
  }

  async delete(key: string): Promise<void> {
    if ((await this.stat(key)) !== undefined) {
      await rm(this.path(key), { force: true });
      await rm(this.detailsPath(key), { force: true });
    }
  }

  async *list(prefix: string): AsyncGenerator<ListedFile> {
    const folder = this.path(prefix.slice(0, prefix.lastIndexOf('/') + 1));
    const entries = await optional(
      readdir(folder, { recursive: true, withFileTypes: true }),
    );
    const keys = (entries ?? [])
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        key: relative(this.directory, join(entry.parentPath, entry.name))
          .split(sep)
          .join('/'),
      }))
      .filter(
        ({ key }) => key.startsWith(prefix) && !key.startsWith(`${RESERVED}/`),
      )
      .sort(byKey);
    for (const { key } of keys) {
      const found = await optional(stat(this.path(key)));
      if (found !== undefined) {
        yield { key, size: found.size, lastModified: found.mtime };
      }
    }
  }

  private path(key: string): string {
    return join(this.directory, key);
  }

  private detailsPath(key: string): string {
    return join(this.reserved, 'details', `${key}.txt`);
  }
}

export function noSignedUrls(backend: string): StorageBackend['signedUrl'] {
  return () =>
    Promise.reject(
      new Error(
        `The ${backend} storage backend has no signed URLs: they need the s3 backend.`,
      ),
    );
}

export function byKey(a: { key: string }, b: { key: string }): number {
  return Buffer.compare(Buffer.from(a.key), Buffer.from(b.key));
}

async function* read(
  path: string,
  range: { start: number; end: number } | undefined,
): AsyncGenerator<Uint8Array> {
  yield* arriving(createReadStream(path, range) as AsyncIterable<Uint8Array>);
}

async function optional<T>(looking: Promise<T>): Promise<T | undefined> {
  try {
    return await looking;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return undefined;
    }
    throw error;
  }
}
