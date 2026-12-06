import { settings } from '@tessellation/core';

import { HttpError } from './errors.js';

export interface UploadOptions {
  /** The largest body accepted, such as `"5gb"`. Defaults to `http.bodyLimit`. */
  limit?: number | string;
  /** Content types accepted, such as `['image/*']`. Defaults to any. */
  types?: readonly string[];
}

/** A route body declared with `upload()`. */
export class UploadBody {
  /** The limit in bytes, or undefined for `http.bodyLimit`. */
  readonly limit: number | undefined;
  readonly types: readonly string[] | undefined;

  constructor(options: UploadOptions) {
    if (options.limit === undefined) {
      this.limit = undefined;
    } else {
      const limit = settings.parseSize(options.limit);
      if (limit === undefined) {
        throw new TypeError(
          `upload() needs a limit in bytes or a size such as "5gb", not ${JSON.stringify(options.limit)}.`,
        );
      }
      this.limit = limit;
    }
    if (options.types !== undefined) {
      if (options.types.length === 0) {
        throw new TypeError(
          'upload() needs at least one content type, or none to accept any.',
        );
      }
      for (const type of options.types) {
        if (!/^[\w.+-]+\/(?:\*|[\w.+-]+)$/.test(type)) {
          throw new TypeError(
            `upload() takes content types such as "image/png" or "image/*", not ${JSON.stringify(type)}.`,
          );
        }
      }
      this.types = options.types.map((type) => type.toLowerCase());
    } else {
      this.types = undefined;
    }
  }

  /** Whether a request's `content-type` is one this route accepts. */
  accepts(contentType: string | undefined): boolean {
    if (this.types === undefined) {
      return true;
    }
    const essence = (contentType ?? '')
      .replace(/;.*$/s, '')
      .trim()
      .toLowerCase();
    if (essence === '') {
      return false;
    }
    return this.types.some((type) =>
      type.endsWith('/*')
        ? essence.startsWith(type.slice(0, -1))
        : essence === type,
    );
  }
}

/**
 * Streams a route's request body to the handler as an `Upload`.
 *
 * ```ts
 * r.put('/files/:name', {
 *   body: upload({ limit: '5gb', types: ['image/*'] }),
 *   handler: ({ params, body }) => inject(Storage).put(params.name, body.stream()),
 * });
 * ```
 */
export function upload(options: UploadOptions = {}): UploadBody {
  return new UploadBody(options);
}

/** A request body as it arrives, for routes declared with `upload()`. Read it once. */
export class Upload implements AsyncIterable<Uint8Array> {
  private read = false;

  /** The `content-type` header, as sent. */
  readonly contentType: string | undefined;
  /** The `content-length` header, if the client declared one. */
  readonly length: number | undefined;
  private readonly signal: AbortSignal;

  constructor(
    private readonly source: AsyncIterable<Uint8Array>,
    info: {
      readonly contentType: string | undefined;
      readonly length: number | undefined;
      readonly signal: AbortSignal;
    },
  ) {
    this.contentType = info.contentType;
    this.length = info.length;
    this.signal = info.signal;
  }

  /** True once reading has started. */
  get consumed(): boolean {
    return this.read;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    if (this.read) {
      throw new HttpError(500, 'The request body can only be read once.', {
        code: 'body_already_read',
      });
    }
    this.read = true;
    const { signal } = this;
    signal.throwIfAborted();
    const iterator = this.source[Symbol.asyncIterator]();
    const { promise: aborted, reject } = Promise.withResolvers<never>();
    const onAbort = (): void => {
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // eslint-disable-next-line tessellation/require-error-cause -- marks the rejection handled; the race below still receives it.
    aborted.catch(() => undefined);
    try {
      for (;;) {
        const result = await Promise.race([iterator.next(), aborted]);
        if (result.done === true) {
          return;
        }
        yield result.value;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** The body as a web `ReadableStream`. */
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

  /** The whole body, read into memory. */
  async bytes(): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of this) {
      chunks.push(chunk);
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  }

  /** The whole body as UTF-8 text. */
  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
  }
}
