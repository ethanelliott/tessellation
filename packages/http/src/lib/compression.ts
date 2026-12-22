import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, zstdCompress } from 'node:zlib';

import { type Encoding, negotiateEncoding } from './accept-encoding.js';
import { mergeVary } from './headers.js';
import { StreamCompressor } from './stream-compressor.js';

interface CompressionSettings {
  readonly encodings: readonly Encoding[];
  readonly threshold: number;
}

const COMPRESSORS: Record<Encoding, (data: Buffer) => Promise<Buffer>> = {
  zstd: (data) =>
    promisify(zstdCompress)(data, {
      params: { [constants.ZSTD_c_compressionLevel]: 3 },
    }),
  br: (data) =>
    promisify(brotliCompress)(data, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 4,
        [constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength,
      },
    }),
  gzip: (data) => promisify(gzip)(data, { level: 6 }),
};

const COMPRESSIBLE =
  /^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml)\b|application\/(?:javascript|x-javascript|ecmascript)\b|image\/svg\+xml\b)/i;

/** Negotiates and applies response compression. */
export class Compressor {
  private readonly encodings: readonly Encoding[];
  private readonly threshold: number;
  private readonly cache = new WeakMap<Uint8Array, Map<Encoding, Buffer>>();

  constructor(settings: CompressionSettings) {
    this.encodings = settings.encodings;
    this.threshold = settings.threshold;
  }

  /** Compresses `body` if the client accepts it, updating the headers. Returns the body to send. */
  async apply(
    acceptEncoding: string | undefined,
    headers: Record<string, string>,
    body: string | Uint8Array,
  ): Promise<string | Uint8Array> {
    const size =
      typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
    const encoding = this.choose(acceptEncoding, headers, size);
    if (encoding === undefined) {
      return body;
    }

    if (typeof body === 'string') {
      return COMPRESSORS[encoding](Buffer.from(body));
    }

    let cached = this.cache.get(body);
    if (cached === undefined) {
      cached = new Map();
      this.cache.set(body, cached);
    }
    let compressed = cached.get(encoding);
    if (compressed === undefined) {
      compressed = await COMPRESSORS[encoding](
        Buffer.from(body.buffer, body.byteOffset, body.byteLength),
      );
      cached.set(encoding, compressed);
    }
    return compressed;
  }

  stream(
    acceptEncoding: string | undefined,
    headers: Record<string, string>,
  ): StreamCompressor | undefined {
    const size = Number(headers['content-length'] ?? Infinity);
    const encoding = this.choose(acceptEncoding, headers, size);
    return encoding === undefined ? undefined : new StreamCompressor(encoding);
  }

  private choose(
    acceptEncoding: string | undefined,
    headers: Record<string, string>,
    size: number,
  ): Encoding | undefined {
    if (!transformable(headers)) {
      return undefined;
    }
    headers['vary'] = mergeVary(headers['vary'], 'Accept-Encoding');
    const encoding =
      size < this.threshold
        ? undefined
        : negotiateEncoding(acceptEncoding, this.encodings);
    if (encoding !== undefined) {
      headers['content-encoding'] = encoding;
      const { etag = '' } = headers;
      if (etag.startsWith('"')) {
        headers['etag'] = `W/${etag}`;
      }
    }
    return encoding;
  }
}

function transformable(headers: Readonly<Record<string, string>>): boolean {
  return (
    COMPRESSIBLE.test(headers['content-type'] ?? '') &&
    !Object.hasOwn(headers, 'content-encoding') &&
    !Object.hasOwn(headers, 'content-range') &&
    !/\bno-transform\b/i.test(headers['cache-control'] ?? '')
  );
}
