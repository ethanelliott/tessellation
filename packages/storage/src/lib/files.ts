import { buffer } from 'node:stream/consumers';

import { arriving } from './arriving.js';

/** What can be stored. Streams are uploaded in parts, without holding them in memory. */
export type FileContent =
  string | Uint8Array | Blob | AsyncIterable<Uint8Array>;

export interface PutOptions {
  /** Such as `image/png`. Defaults to the type of a `Blob` or `File`, else `application/octet-stream`. */
  readonly contentType?: string;
}

export interface GetOptions {
  /** Only these bytes, counted from 0, both ends included. */
  readonly range?: { readonly start: number; readonly end?: number };
}

export interface ListedFile {
  readonly key: string;
  readonly size: number;
  readonly lastModified: Date;
}

export interface FileInfo extends ListedFile {
  readonly contentType: string;
  /** Changes when the content does. */
  readonly etag: string;
}

/** A file and its content, which can be read once. */
export class StoredFile implements FileInfo {
  readonly key: string;
  /** Size of the whole file, also when a `range` was asked for. */
  readonly size: number;
  readonly lastModified: Date;
  readonly contentType: string;
  readonly etag: string;

  constructor(
    info: FileInfo,
    /** The content, as it arrives. */
    readonly body: AsyncIterable<Uint8Array>,
  ) {
    this.key = info.key;
    this.size = info.size;
    this.lastModified = info.lastModified;
    this.contentType = info.contentType;
    this.etag = info.etag;
  }

  /** The content in memory. */
  async bytes(): Promise<Uint8Array> {
    return buffer(this.body);
  }

  /** The content as UTF-8 text. */
  async text(): Promise<string> {
    return (await buffer(this.body)).toString('utf8');
  }
}

export interface StorageBackend {
  put: (
    key: string,
    content: FileContent,
    contentType: string,
  ) => Promise<void>;
  get: (key: string, options: GetOptions) => Promise<StoredFile | undefined>;
  stat: (key: string) => Promise<FileInfo | undefined>;
  delete: (key: string) => Promise<void>;
  list: (prefix: string) => AsyncIterable<ListedFile>;
  signedUrl: (key: string, options: SignedUrl) => Promise<string>;
}

export interface SignedUrl {
  readonly method: 'GET' | 'PUT';
  readonly expiresIn: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
}

export async function* chunksOf(
  content: FileContent,
): AsyncGenerator<Uint8Array> {
  if (typeof content === 'string') {
    yield Buffer.from(content);
  } else if (content instanceof Uint8Array) {
    yield content;
  } else if (content instanceof Blob) {
    yield* arriving(content.stream());
  } else {
    yield* arriving(content);
  }
}

export function bytesIn(
  { range }: GetOptions,
  size: number,
): { start: number; end: number } | undefined {
  if (range === undefined) {
    return undefined;
  }
  const { start, end = size - 1 } = range;
  if (start >= size) {
    throw new RangeError(`The file has ${size} bytes; none from ${start} on.`);
  }
  return { start, end: Math.min(end, size - 1) };
}
