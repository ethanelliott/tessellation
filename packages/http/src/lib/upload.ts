import { settings } from '@tessellation/core';

import { HttpError } from './errors.js';

export interface UploadOptions {
  /**
   * The largest body accepted, in bytes or as a size such as `"5gb"`.
   * Defaults to `http.bodyLimit`. Bodies declaring a larger
   * `content-length` are refused before any of them is read; others fail
   * with a 413 once they pass it.
   */
  limit?: number | string;
  /**
   * Content types accepted, such as `['image/png', 'image/*']`; others get
   * 415. Any type is accepted when left out.
   */
  types?: readonly string[];
}

/**
 * A route body that is streamed rather than read into memory, as
 * `upload()` declares it.
 */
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
    const essence = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase();
    if (essence === undefined || essence === '') {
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
 * Streams a route's request body instead of reading it into memory, so
 * uploads larger than `http.bodyLimit` can go straight to disk or storage.
 * The handler's `body` is then an `Upload`:
 *
 * ```ts
 * r.put('/files/:name', {
 *   body: upload({ limit: '5gb', types: ['image/*', 'application/pdf'] }),
 *   handler: async ({ params, body, signal }) => {
 *     await inject(Storage).put(params.name, body.stream(), {
 *       contentType: body.contentType,
 *       signal,
 *     });
 *   },
 * });
 * ```
 *
 * Middleware (authentication, rate limits) runs before anything is read, and
 * reading pauses while the handler falls behind, so a slow destination slows
 * the client down rather than filling memory.
 */
export function upload(options: UploadOptions = {}): UploadBody {
  return new UploadBody(options);
}

/**
 * A request body as it arrives, for routes declared with `upload()`. Read it
 * once: iterate it (`for await`), pass it to a function taking an async
 * iterable (such as `pipeline()` from `node:stream/promises`), or use
 * `stream()`, `bytes()` or `text()`.
 *
 * Reading fails with a 413 `HttpError` past the route's limit, with a 400
 * if the client disconnects, and with the request signal's reason if it is
 * aborted (a timeout, a shutdown). Thrown out of the handler, they become
 * the response as usual.
 */
export class Upload implements AsyncIterable<Uint8Array> {
  private read = false;

  constructor(
    private readonly source: AsyncIterable<Uint8Array>,
    /** The `content-type` header, as sent. */
    readonly contentType: string | undefined,
    /** The `content-length` header, if the client declared one. */
    readonly length: number | undefined,
    private readonly signal: AbortSignal,
  ) {}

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
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason as Error);
      signal.addEventListener('abort', onAbort, { once: true });
    });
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
      signal.removeEventListener('abort', onAbort as () => void);
    }
  }

  /** The body as a web `ReadableStream`, for `fetch()` and storage SDKs. */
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
    return chunks.length === 1
      ? (chunks[0] as Uint8Array)
      : Buffer.concat(chunks);
  }

  /** The whole body as UTF-8 text. */
  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
  }
}
