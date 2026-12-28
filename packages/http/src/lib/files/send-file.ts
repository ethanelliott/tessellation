import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

import { etagMatches } from '../etag.js';
import type { HttpRequest } from '../request.js';

const CHUNK = 64 * 1024;

export interface FileVersion {
  readonly size: number;
  readonly etag: string;
  readonly lastModified: Date;
}

export interface FilePlan {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly start: number;
  readonly length: number;
  readonly withBody: boolean;
}

interface ByteRange {
  readonly start: number;
  readonly end: number;
}

export function planFile(
  request: HttpRequest,
  { status, headers }: { status: number; headers: Record<string, string> },
  { size, etag, lastModified: modified }: FileVersion,
): FilePlan {
  const lastModified = modified.toUTCString();
  const head = request.method === 'HEAD';
  const whole = { status, headers, start: 0, length: size, withBody: !head };
  if (status !== 200 || (!head && request.method !== 'GET')) {
    return whole;
  }
  headers['etag'] = etag;
  headers['last-modified'] = lastModified;
  headers['accept-ranges'] = 'bytes';

  if (notModified(request, etag, modified)) {
    delete headers['content-type'];
    delete headers['content-encoding'];
    return { status: 304, headers, start: 0, length: 0, withBody: false };
  }
  const header = request.headers['range'];
  if (
    head ||
    header === undefined ||
    !rangeApplies(request, etag, lastModified)
  ) {
    return whole;
  }
  const range = parseRange(header, size);
  if (range === 'unsatisfiable') {
    headers['content-range'] = `bytes */${size}`;
    delete headers['content-type'];
    delete headers['content-encoding'];
    return { status: 416, headers, start: 0, length: 0, withBody: false };
  }
  if (range === undefined) {
    return whole;
  }
  headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
  return {
    status: 206,
    headers,
    start: range.start,
    length: range.end - range.start + 1,
    withBody: true,
  };
}

export function versionOnDisk(
  stats: Stats,
  encoding: string | undefined,
): FileVersion {
  return {
    size: stats.size,
    etag: etagOf(stats, encoding),
    lastModified: stats.mtime,
  };
}

function etagOf(stats: Stats, encoding: string | undefined): string {
  const version = `${stats.size.toString(36)}-${Math.floor(stats.mtimeMs).toString(36)}`;
  return `"${encoding === undefined ? version : `${version}-${encoding}`}"`;
}

function notModified(
  request: HttpRequest,
  etag: string,
  modified: Date,
): boolean {
  const ifNoneMatch = request.headers['if-none-match'];
  if (ifNoneMatch !== undefined) {
    return etagMatches(ifNoneMatch, etag);
  }
  const since = Date.parse(request.headers['if-modified-since'] ?? '');
  return (
    !Number.isNaN(since) &&
    Math.floor(modified.getTime() / 1000) * 1000 <= since
  );
}

function rangeApplies(
  request: HttpRequest,
  etag: string,
  lastModified: string,
): boolean {
  const ifRange = request.headers['if-range']?.trim();
  return ifRange === undefined || ifRange === etag || ifRange === lastModified;
}

export function parseRange(
  header: string,
  size: number,
): ByteRange | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return undefined;
  }
  const [, first = '', last = ''] = match;
  if (first === '') {
    if (last === '') {
      return undefined;
    }
    const suffix = Number(last);
    return suffix === 0 || size === 0
      ? 'unsatisfiable'
      : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== '' && Number(last) < start) {
    return undefined;
  }
  return start >= size ? 'unsatisfiable' : { start, end };
}

export async function* readFile(
  handle: FileHandle,
  { start, length }: Pick<FilePlan, 'start' | 'length'>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  let position = start;
  const end = start + length;
  while (position < end && !signal.aborted) {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, end - position));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) {
      throw new Error('The file became shorter while it was being sent.');
    }
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}
