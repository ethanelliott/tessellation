import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { settings } from '@tessellation/core';

import { notFound } from '../errors.js';
import { Reply } from '../reply.js';
import { contentTypeOf } from './content-types.js';

/** The body of a reply that sends a file from disk. */
export class FileBody {
  constructor(readonly path: string) {}
}

export interface FileOptions {
  /** Defaults to a type found from the file's extension. */
  contentType?: string;
  /** Sends the file as a download, named after the file or this name. */
  download?: boolean | string;
  /** The name to save the file under, when browsers show it instead of downloading it. */
  filename?: string;
  /** How long clients and caches may reuse the file without asking, such as `1h`. */
  maxAge?: settings.Duration;
  /** Marks the file as never changing at this URL, for names that carry a hash. */
  immutable?: boolean;
  headers?: Record<string, string>;
}

/**
 * Sends a file from disk, streamed. Answers conditional requests (`ETag`,
 * `Last-Modified`) with 304 and `Range` requests with 206, and rejects with
 * a 404 when the path is not a file.
 *
 * ```ts
 * r.get('/clips/:id', {
 *   handler: async ({ params }) => file(await inject(Clips).path(params.id)),
 * });
 * ```
 */
export async function file(
  path: string,
  options: FileOptions = {},
): Promise<Reply<FileBody>> {
  const stats = await statIfPresent(path);
  if (stats?.isFile() !== true) {
    throw notFound('The file does not exist.', { code: 'file_not_found' });
  }
  return fileReply(new FileBody(path), options);
}

export function fileReply(
  body: FileBody,
  options: FileOptions,
): Reply<FileBody> {
  const { contentType = contentTypeOf(body.path) } = options;
  const name = basename(body.path);
  return replyWithFile(body, { ...options, contentType, name });
}

interface NamedFileOptions extends FileOptions {
  readonly contentType: string;
  readonly name: string;
}

export function replyWithFile<Body>(
  body: Body,
  options: NamedFileOptions,
): Reply<Body> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  headers['content-type'] = options.contentType;
  const cache = cacheControl(options);
  if (cache !== undefined) {
    headers['cache-control'] ??= cache;
  }
  const disposition = dispositionOf(options);
  if (disposition !== undefined) {
    headers['content-disposition'] = disposition;
  }
  return new Reply(200, body, { headers });
}

export async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  const code =
    error instanceof Error && 'code' in error ? error.code : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG';
}

export function cacheControl(
  options: Pick<FileOptions, 'maxAge' | 'immutable'>,
): string | undefined {
  const { maxAge, immutable = false } = options;
  if (maxAge === undefined && !immutable) {
    return undefined;
  }
  const ms =
    maxAge === undefined
      ? 31_536_000_000
      : settings.toMilliseconds(maxAge, 'maxAge');
  if (!Number.isFinite(ms)) {
    throw new TypeError('maxAge must be finite.');
  }
  const seconds = Math.floor(ms / 1000);
  return `public, max-age=${seconds}${immutable ? ', immutable' : ''}`;
}

function dispositionOf({
  download = false,
  filename,
  name,
}: NamedFileOptions): string | undefined {
  if (download !== false) {
    return attachment(download === true ? (filename ?? name) : download);
  }
  return filename === undefined ? undefined : disposition('inline', filename);
}

export function attachment(name: string): string {
  return disposition('attachment', name);
}

function disposition(type: 'attachment' | 'inline', name: string): string {
  const fallback = name.replaceAll(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replaceAll(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
