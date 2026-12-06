import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, zstdCompress } from 'node:zlib';

import { appendVary } from './headers.js';

export type Encoding = 'zstd' | 'br' | 'gzip';

export interface CompressionOptions {
  /** Encodings to offer, most preferred first. Defaults to zstd, br, gzip. */
  encodings?: readonly Encoding[];
  /** Smallest body worth compressing, in bytes. Defaults to 1024. */
  threshold?: number;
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

  constructor(options: CompressionOptions = {}) {
    this.encodings = options.encodings ?? ['zstd', 'br', 'gzip'];
    this.threshold = options.threshold ?? 1024;
  }

  /** Compresses `body` if the client accepts it, updating the headers. Returns the body to send. */
  async apply(
    acceptEncoding: string | undefined,
    headers: Record<string, string>,
    body: string | Uint8Array,
  ): Promise<string | Uint8Array> {
    const type = headers['content-type'] ?? '';
    if (
      !COMPRESSIBLE.test(type) ||
      Object.hasOwn(headers, 'content-encoding') ||
      /\bno-transform\b/i.test(headers['cache-control'] ?? '')
    ) {
      return body;
    }

    appendVary(headers, 'Accept-Encoding');

    const size =
      typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
    const encoding =
      size < this.threshold ? undefined : this.negotiate(acceptEncoding);
    if (encoding === undefined) {
      return body;
    }

    headers['content-encoding'] = encoding;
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

  /** The most preferred encoding the client accepts (q > 0), if any. */
  negotiate(acceptEncoding: string | undefined): Encoding | undefined {
    if (acceptEncoding === undefined || acceptEncoding === '') {
      return undefined;
    }

    const quality = new Map<string, number>();
    for (const part of acceptEncoding.split(',')) {
      const [name = '', ...params] = part.trim().toLowerCase().split(';');
      const q = params
        .map((param) => param.trim())
        .find((param) => param.startsWith('q='));
      quality.set(name.trim(), q === undefined ? 1 : qualityValue(q.slice(2)));
    }

    let best: Encoding | undefined;
    let bestQuality = 0;
    for (const encoding of this.encodings) {
      const q = quality.get(encoding) ?? quality.get('*') ?? 0;
      if (q > bestQuality) {
        best = encoding;
        bestQuality = q;
      }
    }
    return best;
  }
}

/** A `q=` weight; one that is not a number counts as 0. */
function qualityValue(text: string): number {
  const value = Number(text);
  return Number.isNaN(value) ? 0 : value;
}
