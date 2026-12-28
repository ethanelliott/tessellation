import { basename } from 'node:path';

import { notFound } from '../errors.js';
import type { Reply } from '../reply.js';
import { releaseSource } from '../streaming.js';
import { type FileOptions, replyWithFile } from './file.js';
import type { FilePlan, FileVersion } from './send-file.js';

/** What a `FileSource` knows about a file. */
export interface StoredFileInfo {
  /** The size of the whole file in bytes. */
  readonly size: number;
  readonly lastModified: Date;
  readonly contentType: string;
  /** Changes when the content does. */
  readonly etag: string;
}

/** A file of a `FileSource`, with its content. */
export interface StoredFileContent extends StoredFileInfo {
  readonly body: AsyncIterable<Uint8Array>;
}

/** Where `storedFile()` reads from: a storage of `@tessellation/storage`, or anything else with these two methods. */
export interface FileSource {
  /** What is known about a file, or undefined if there is none. */
  stat: (key: string) => Promise<StoredFileInfo | undefined>;
  /** A file with its content, or only the bytes of `range`, both ends included. */
  get: (
    key: string,
    options: {
      readonly range?: { readonly start: number; readonly end: number };
    },
  ) => Promise<StoredFileContent | undefined>;
}

/** The body of a reply that sends a file from a `FileSource`. */
export class StoredFileBody {
  constructor(
    readonly source: FileSource,
    readonly key: string,
    readonly info: StoredFileInfo,
  ) {}
}

const ACTIVE_TYPE = /^(?:text\/html|text\/xsl|[^;]*\bxml)\b/i;

/**
 * Sends a file from a storage, streamed, as `file()` does from disk: it
 * answers conditional requests with 304 and `Range` requests with 206, and
 * rejects with a 404 when there is no such file. The storage is asked only for
 * the bytes that are sent.
 *
 * The content type is the stored one, which may come from whoever uploaded the
 * file. So a stored page or SVG is sent with `content-security-policy:
 * sandbox`, and its scripts don't run. Pass `contentType` to decide yourself.
 *
 * ```ts
 * r.get('/clips/:id', {
 *   handler: ({ params }) =>
 *     storedFile(inject(Storage), `clips/${params.id}`, { maxAge: '1h' }),
 * });
 * ```
 */
export async function storedFile(
  source: FileSource,
  key: string,
  options: FileOptions = {},
): Promise<Reply<StoredFileBody>> {
  const info = await source.stat(key);
  if (info === undefined) {
    throw notFound('The file does not exist.', { code: 'file_not_found' });
  }
  const { contentType = info.contentType } = options;
  const reply = replyWithFile(new StoredFileBody(source, key, info), {
    ...options,
    contentType,
    name: basename(key),
  });
  return options.contentType === undefined &&
    ACTIVE_TYPE.test(contentType) &&
    !('content-security-policy' in reply.headers)
    ? reply.header('content-security-policy', 'sandbox')
    : reply;
}

export function versionOf({
  size,
  etag,
  lastModified,
}: StoredFileInfo): FileVersion {
  return { size, lastModified, etag: `"${etag.replaceAll('"', '')}"` };
}

export async function openStored(
  { source, key }: StoredFileBody,
  { status, start, length }: FilePlan,
): Promise<StoredFileContent> {
  const range = { start, end: start + length - 1 };
  const content = await source.get(key, status === 206 ? { range } : {});
  if (content === undefined) {
    throw new Error(
      `The stored file ${JSON.stringify(key)} was deleted before it could be sent.`,
    );
  }
  return content;
}

export async function discard({ body }: StoredFileContent): Promise<void> {
  await releaseSource(body);
}
