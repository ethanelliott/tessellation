import { settings } from '@tessellation/core';

import { badRequest, HttpError } from './errors.js';

const CRLF = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');
const MAX_HEADER_BYTES = 16 * 1024;
const TOKEN = /^[\w!#$%&'*+.^`|~-]+$/;

export interface MultipartOptions {
  /** The most parts accepted. Defaults to 100. */
  maxParts?: number;
  /** The largest field (a part without a filename) accepted, such as `"64kb"`, the default. */
  maxFieldSize?: settings.Size;
}

interface Limits {
  readonly maxParts: number;
  readonly maxFieldSize: number;
}

/** One part of a `multipart/form-data` body: a field, or a file when it has a `filename`. Read it once, before the next part. */
export class MultipartPart implements AsyncIterable<Uint8Array> {
  /** The form field's name. */
  readonly name: string;
  /** The file's name, as the client sent it; undefined for plain fields. Never use it as a path. */
  readonly filename: string | undefined;
  /** The part's content type: `text/plain` for fields and `application/octet-stream` for files when not sent. */
  readonly contentType: string;
  /** The part's headers, by lower-case name. */
  readonly headers: Readonly<Record<string, string>>;
  private read = false;

  constructor(
    headers: Readonly<Record<string, string>>,
    private readonly body: AsyncGenerator<Buffer>,
  ) {
    const disposition = parseDisposition(headers['content-disposition']);
    this.name = disposition.name;
    this.filename = disposition.filename;
    this.headers = headers;
    this.contentType =
      headers['content-type'] ??
      (this.filename === undefined ? 'text/plain' : 'application/octet-stream');
  }

  /** True once reading has started. */
  get consumed(): boolean {
    return this.read;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    if (this.read) {
      throw new HttpError(500, 'A multipart part can only be read once.', {
        code: 'body_already_read',
      });
    }
    this.read = true;
    for (;;) {
      const next = await this.body.next();
      if (next.done === true) {
        return;
      }
      yield next.value;
    }
  }

  /** The part as a web `ReadableStream`. */
  stream(): ReadableStream<Uint8Array> {
    const iterator = this[Symbol.asyncIterator]();
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const result = await iterator.next();
          if (result.done === true) {
            controller.close();
          } else {
            controller.enqueue(result.value);
          }
        },
        async cancel() {
          await iterator.return(undefined);
        },
      },
      { highWaterMark: 0 },
    );
  }

  /** The whole part, read into memory. */
  async bytes(): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of this) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** The whole part as UTF-8 text. */
  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
  }

  async drain(): Promise<void> {
    this.read = true;
    while ((await this.body.next()).done !== true) {
      continue;
    }
  }
}

export function multipartLimits(options: MultipartOptions): Limits {
  const maxParts = options.maxParts ?? 100;
  if (!Number.isInteger(maxParts) || maxParts < 1) {
    throw new TypeError('parts() needs a positive whole maxParts.');
  }
  return {
    maxParts,
    maxFieldSize: settings.toBytes(
      options.maxFieldSize ?? '64kb',
      'parts() maxFieldSize',
    ),
  };
}

export function boundaryOf(contentType: string | undefined): string {
  const [essence = '', ...params] = (contentType ?? '').split(';');
  if (essence.trim().toLowerCase() !== 'multipart/form-data') {
    throw new HttpError(415, 'The request body is not multipart/form-data.', {
      code: 'unsupported_media_type',
    });
  }
  for (const param of params) {
    const [key = '', ...rest] = param.split('=');
    if (key.trim().toLowerCase() === 'boundary') {
      const boundary = unquote(rest.join('=').trim());
      if (/^[ -~]{1,70}$/.test(boundary)) {
        return boundary;
      }
    }
  }
  throw invalid('The multipart/form-data content-type has no valid boundary.');
}

export class MultipartReader {
  private buffer: Buffer = CRLF;
  private readonly delimiter: Buffer;
  private failure: Error | undefined;

  constructor(
    private readonly source: AsyncIterator<Uint8Array>,
    boundary: string,
    private readonly limits: Limits,
  ) {
    this.delimiter = Buffer.from(`\r\n--${boundary}`);
  }

  async *parts(): AsyncGenerator<MultipartPart> {
    await this.skipPreamble();
    for (let count = 1; !(await this.atEnd()); count += 1) {
      if (count > this.limits.maxParts) {
        throw invalid(
          `The body has more than ${this.limits.maxParts} parts.`,
          413,
        );
      }
      const headers = await this.readHeaders();
      const part = new MultipartPart(headers, this.partBody(headers));
      yield part;
      await part.drain();
      if (this.failure !== undefined) {
        throw this.failure;
      }
    }
  }

  private async fill(): Promise<void> {
    const next = await this.source.next();
    if (next.done === true) {
      throw invalid('The multipart body ended early.');
    }
    const chunk = Buffer.from(
      next.value.buffer,
      next.value.byteOffset,
      next.value.byteLength,
    );
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
  }

  private async skipPreamble(): Promise<void> {
    for (;;) {
      const at = this.buffer.indexOf(this.delimiter);
      if (at !== -1) {
        this.buffer = this.buffer.subarray(at + this.delimiter.length);
        return;
      }
      this.buffer = this.buffer.subarray(
        Math.max(0, this.buffer.length - this.delimiter.length + 1),
      );
      await this.fill();
    }
  }

  private async atEnd(): Promise<boolean> {
    for (;;) {
      const padding = this.buffer.findIndex(
        (byte) => byte !== 0x20 && byte !== 0x09,
      );
      this.buffer = this.buffer.subarray(
        padding === -1 ? this.buffer.length : padding,
      );
      if (this.buffer.length >= 2) {
        const next = this.buffer.subarray(0, 2);
        this.buffer = this.buffer.subarray(2);
        if (next.toString('latin1') === '--') {
          return true;
        }
        if (next.equals(CRLF)) {
          return false;
        }
        throw invalid('A multipart boundary is followed by unexpected bytes.');
      }
      await this.fill();
    }
  }

  private async readHeaders(): Promise<Record<string, string>> {
    for (;;) {
      if (this.buffer.subarray(0, 2).equals(CRLF)) {
        this.buffer = this.buffer.subarray(2);
        return {};
      }
      const end = this.buffer.indexOf(HEADER_END);
      if (end !== -1) {
        const block = this.buffer.subarray(0, end).toString('utf8');
        this.buffer = this.buffer.subarray(end + HEADER_END.length);
        return parseHeaders(block);
      }
      if (this.buffer.length > MAX_HEADER_BYTES) {
        throw invalid('A multipart part has headers that are too large.', 431);
      }
      await this.fill();
    }
  }

  private async *partBody(
    headers: Readonly<Record<string, string>>,
  ): AsyncGenerator<Buffer> {
    try {
      yield* this.readPart(headers);
    } catch (error) {
      this.failure =
        error instanceof Error
          ? error
          : new Error('Reading the multipart body failed.', { cause: error });
      throw error;
    }
  }

  private async *readPart(
    headers: Readonly<Record<string, string>>,
  ): AsyncGenerator<Buffer> {
    const { filename } = parseDisposition(headers['content-disposition']);
    const isField = filename === undefined;
    let size = 0;
    for (;;) {
      const at = this.buffer.indexOf(this.delimiter);
      const ready =
        at === -1
          ? Math.max(0, this.buffer.length - this.delimiter.length + 1)
          : at;
      size += ready;
      if (isField && size > this.limits.maxFieldSize) {
        throw invalid('A multipart field is too large.', 413);
      }
      if (ready > 0) {
        const chunk = this.buffer.subarray(0, ready);
        this.buffer = this.buffer.subarray(ready);
        yield chunk;
      }
      if (at !== -1) {
        this.buffer = this.buffer.subarray(this.delimiter.length);
        return;
      }
      await this.fill();
    }
  }
}

function parseHeaders(block: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of block.split('\r\n')) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).trim().toLowerCase();
    if (colon <= 0 || !TOKEN.test(name)) {
      throw invalid('A multipart part has a malformed header.');
    }
    headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}

function parseDisposition(header: string | undefined): {
  name: string;
  filename: string | undefined;
} {
  const [type = '', ...params] = splitParams(header ?? '');
  const values = new Map<string, string>();
  for (const param of params) {
    const equals = param.indexOf('=');
    if (equals > 0) {
      values.set(
        param.slice(0, equals).trim().toLowerCase(),
        unquote(param.slice(equals + 1).trim()),
      );
    }
  }
  const name = values.get('name');
  if (type.trim().toLowerCase() !== 'form-data' || name === undefined) {
    throw invalid(
      'A multipart part needs a content-disposition of form-data with a name.',
    );
  }
  return { name, filename: extendedFilename(values) ?? values.get('filename') };
}

function extendedFilename(values: Map<string, string>): string | undefined {
  const match = /^utf-8''(.*)$/i.exec(values.get('filename*') ?? '');
  if (match === null) {
    return undefined;
  }
  const bytes = match[1].replace(/%([\da-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function splitParams(header: string): string[] {
  const params: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < header.length; index += 1) {
    const char = header[index];
    if (char === '\\' && quoted) {
      current += char + (header[index + 1] ?? '');
      index += 1;
    } else if (char === ';' && !quoted) {
      params.push(current);
      current = '';
    } else {
      quoted = char === '"' ? !quoted : quoted;
      current += char;
    }
  }
  params.push(current);
  return params;
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replace(/\\(.)/g, '$1')
    : value;
}

function invalid(message: string, status = 400): HttpError {
  return status === 400
    ? badRequest(message, { code: 'invalid_multipart' })
    : new HttpError(status, message, {
        code: status === 413 ? 'multipart_too_large' : 'invalid_multipart',
      });
}
