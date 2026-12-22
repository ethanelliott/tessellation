import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import {
  type BrotliCompress,
  constants,
  createBrotliCompress,
  createGzip,
  createZstdCompress,
  type Gzip,
  type ZstdCompress,
} from 'node:zlib';

import type { Encoding } from './accept-encoding.js';
import type { ResponseStream } from './request.js';

const WINDOW_BITS = 18;
const BATCH = 16 * 1024;

const ENCODERS: Record<Encoding, () => BrotliCompress | Gzip | ZstdCompress> = {
  zstd: () =>
    createZstdCompress({
      params: {
        [constants.ZSTD_c_compressionLevel]: 3,
        [constants.ZSTD_c_windowLog]: WINDOW_BITS,
      },
    }),
  br: () =>
    createBrotliCompress({
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 4,
        [constants.BROTLI_PARAM_LGWIN]: WINDOW_BITS,
      },
    }),
  gzip: () => createGzip({ level: 6 }),
};

const FLUSH: Record<Encoding, number> = {
  zstd: constants.ZSTD_e_flush,
  br: constants.BROTLI_OPERATION_FLUSH,
  gzip: constants.Z_SYNC_FLUSH,
};

export class StreamCompressor {
  private readonly encoder: BrotliCompress | Gzip | ZstdCompress;
  private readonly done: Promise<void>;
  private flushing: NodeJS.Immediate | undefined;
  private finishing = false;
  private batch: Uint8Array[] = [];
  private batched = 0;

  constructor(private readonly encoding: Encoding) {
    this.encoder = ENCODERS[encoding]();
    this.done = finished(this.encoder);
    // eslint-disable-next-line tessellation/require-error-cause -- marks the rejection handled; finish() still receives it.
    this.done.catch(() => undefined);
  }

  wrap(out: ResponseStream): ResponseStream {
    this.encoder.on('data', (chunk: Uint8Array) => {
      const wait = out.write(chunk);
      if (wait !== undefined && !this.finishing) {
        this.encoder.pause();
        void wait.then(() => this.encoder.resume());
      }
    });
    return {
      write: (chunk) => this.write(chunk),
      end: () => out.end(),
      destroy: () => out.destroy(),
    };
  }

  async finish(): Promise<void> {
    this.finishing = true;
    clearImmediate(this.flushing);
    this.compress();
    this.encoder.end();
    this.encoder.resume();
    await this.done;
  }

  destroy(): void {
    clearImmediate(this.flushing);
    this.encoder.destroy();
  }

  private write(chunk: string | Uint8Array): Promise<void> | undefined {
    const bytes = Buffer.from(chunk);
    this.batch.push(bytes);
    this.batched += bytes.byteLength;
    this.flushing ??= setImmediate(() => {
      this.flushing = undefined;
      this.compress();
      this.encoder.flush(FLUSH[this.encoding]);
    });
    return this.batched < BATCH || this.compress() ? undefined : this.drained();
  }

  private compress(): boolean {
    if (this.batched === 0) {
      return true;
    }
    const bytes = Buffer.concat(this.batch, this.batched);
    this.batch = [];
    this.batched = 0;
    return this.encoder.write(bytes);
  }

  private async drained(): Promise<void> {
    await once(this.encoder, 'drain');
  }
}
