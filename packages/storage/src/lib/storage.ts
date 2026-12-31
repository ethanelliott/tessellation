import {
  currentSignal,
  type Histogram,
  inject,
  MetricsRegistry,
  settings,
  Tracer,
} from '@tessellation/core';

import type {
  FileContent,
  FileInfo,
  GetOptions,
  ListedFile,
  PutOptions,
  StorageBackend,
  StoredFile,
} from './files.js';
import { checkedKey } from './key.js';

export interface DownloadUrlOptions {
  /** How long the URL works. Defaults to 15m; S3 allows up to 7 days. */
  readonly expiresIn?: settings.Duration;
  /** Save the file under this name instead of showing it. */
  readonly filename?: string;
}

export interface UploadUrlOptions {
  /** How long the URL works. Defaults to 15m; S3 allows up to 7 days. */
  readonly expiresIn?: settings.Duration;
  /** The `Content-Type` the upload has to have. */
  readonly contentType: string;
  /** The `Content-Length` the upload has to have. Without it, any size is accepted. */
  readonly size?: number;
}

/**
 * Keeps files by key, such as `avatars/7.png`.
 *
 * ```ts
 * await inject(Storage).put(`avatars/${user.id}`, body.image);
 * ```
 */
export class FileStorage {
  private readonly tracer = inject(Tracer);
  private readonly durations: Histogram = inject(MetricsRegistry).histogram(
    'storage_operation_duration_seconds',
    'Storage operation duration in seconds, by operation. A get ends when the content starts.',
    { labels: ['storage', 'operation', 'outcome'], unit: 's' },
  );

  constructor(
    /** The storage's config section, such as `storage`. */
    readonly name: string,
    private readonly backend: StorageBackend,
  ) {}

  /** Stores a file, replacing any with the same key once all of it has arrived. */
  async put(
    key: string,
    content: FileContent,
    options: PutOptions = {},
  ): Promise<void> {
    const type = content instanceof Blob ? content.type : '';
    const contentType =
      options.contentType ?? (type === '' ? 'application/octet-stream' : type);
    checkedKey(key);
    checkedType(contentType);
    await this.timed('put', () => this.backend.put(key, content, contentType));
  }

  /**
   * A file with its content, or undefined.
   *
   * ```ts
   * const report = await inject(Storage).get(`reports/${id}`);
   * const text = await report?.text();
   * ```
   *
   * To answer a request with a file, use `storedFile()` of `@tessellation/http`.
   */
  async get(
    key: string,
    options: GetOptions = {},
  ): Promise<StoredFile | undefined> {
    checkedKey(key);
    const { start = 0, end = start } = options.range ?? {};
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start
    ) {
      throw new RangeError(`There are no bytes from ${start} to ${end}.`);
    }
    return this.timed('get', () => this.backend.get(key, options));
  }

  /** What is known about a file without its content, or undefined. */
  async stat(key: string): Promise<FileInfo | undefined> {
    checkedKey(key);
    return this.timed('stat', () => this.backend.stat(key));
  }

  /** Deletes a file, if it exists. */
  async delete(key: string): Promise<void> {
    checkedKey(key);
    await this.timed('delete', () => this.backend.delete(key));
  }

  /**
   * The files whose keys start with `prefix`, in key order.
   *
   * ```ts
   * for await (const { key, size } of storage.list('reports/2026/')) { ... }
   * ```
   */
  list(prefix = ''): AsyncIterable<ListedFile> {
    if (prefix !== '') {
      checkedKey(prefix.replace(/\/$/, ''));
    }
    return this.backend.list(prefix);
  }

  /** A URL that anyone can download the file from for a while, without going through the application. */
  async downloadUrl(
    key: string,
    options: DownloadUrlOptions = {},
  ): Promise<string> {
    const { expiresIn, filename } = options;
    return this.backend.signedUrl(checkedKey(key), {
      method: 'GET',
      expiresIn: seconds(expiresIn),
      headers: {},
      query:
        filename === undefined
          ? {}
          : {
              'response-content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename).replaceAll(/['()*]/g, escape)}`,
            },
    });
  }

  /**
   * A URL that anyone can `PUT` the file to for a while, such as a browser,
   * without going through the application. The request has to carry the same
   * `Content-Type`.
   */
  async uploadUrl(key: string, options: UploadUrlOptions): Promise<string> {
    const { contentType, expiresIn, size } = options;
    return this.backend.signedUrl(checkedKey(key), {
      method: 'PUT',
      expiresIn: seconds(expiresIn),
      headers: {
        'content-type': checkedType(contentType),
        ...(size === undefined ? {} : { 'content-length': String(size) }),
      },
      query: {},
    });
  }

  private async timed<R>(operation: string, fn: () => Promise<R>): Promise<R> {
    const started = performance.now();
    const signal = currentSignal();
    signal?.throwIfAborted();
    let outcome = 'failure';
    try {
      const result = await this.tracer.span(
        `storage ${operation}`,
        (span) => {
          span.setAttribute('storage.name', this.name);
          return fn();
        },
        { kind: 'client' },
      );
      outcome = 'success';
      return result;
    } catch (error) {
      if (signal?.aborted === true && error === signal.reason) {
        outcome = 'interrupted';
      }
      throw error;
    } finally {
      this.durations.observe((performance.now() - started) / 1000, {
        storage: this.name,
        operation,
        outcome,
      });
    }
  }
}

function checkedType(contentType: string): string {
  if (!/^[\u0020-\u007E]+$/.test(contentType)) {
    throw new TypeError(`Invalid content type ${JSON.stringify(contentType)}.`);
  }
  return contentType;
}

const WEEK = 7 * 24 * 60 * 60;

function seconds(expiresIn: settings.Duration = '15m'): number {
  const value =
    settings.toMilliseconds(expiresIn, 'signed URL expiresIn') / 1000;
  if (value < 1 || value > WEEK) {
    throw new RangeError('A signed URL lasts between 1 second and 7 days.');
  }
  return Math.floor(value);
}

function escape(character: string): string {
  return `%${character.charCodeAt(0).toString(16).toUpperCase()}`;
}
