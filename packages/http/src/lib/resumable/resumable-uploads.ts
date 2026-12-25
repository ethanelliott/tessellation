import { inject, Logger, settings } from '@tessellation/core';

import { conflict, HttpError, notFound } from '../errors.js';
import { reply, type Reply } from '../reply.js';
import type { HttpRequest } from '../request.js';
import { type Middleware, routes, type RouteTree } from '../routes.js';
import { type Upload, upload } from '../upload.js';
import {
  type PartStorage,
  PartStore,
  startOf,
  type UploadProgress,
} from './part-store.js';
import {
  checkVersion,
  metadataFrom,
  metadataText,
  numberFrom,
  PATCH_TYPE,
  TUS_VERSION,
} from './tus-headers.js';

/** An upload a client asks to start. */
export interface NewUpload {
  /** The size of the whole file, in bytes. */
  readonly size: number;
  /** What the client says about the file, usually `filename` and `filetype`. */
  readonly metadata: Readonly<Record<string, string>>;
}

/** An upload that has arrived in full. */
export interface FinishedUpload extends NewUpload {
  readonly id: string;
  /** The content, as it is read from storage. Each call starts from the beginning. */
  stream: () => AsyncIterable<Uint8Array>;
}

export interface ResumableUploadOptions {
  /** Where to keep the parts until the upload is finished, called in the request: `() => inject(Storage)`. */
  storage: () => PartStorage;
  /** The largest file accepted, such as `"5gb"`. */
  limit: settings.Size;
  /**
   * Called in the request that brings the last bytes, to put the file where it
   * belongs. The parts are deleted once it is done. When it fails the client
   * gets the error, and it is called again when the client retries.
   */
  finished: (upload: FinishedUpload) => unknown;
  /** Called before an upload starts. Throw an error such as `forbidden()` to refuse it. */
  accept?: (upload: NewUpload) => unknown;
  /** Runs before each request, for example `authenticated()`. */
  middleware?: readonly Middleware[];
  /** How long an upload may take from start to finish. What is left of it is deleted afterwards. Defaults to `24h`. */
  expires?: settings.Duration;
  /** The start of the keys of the parts. Defaults to `uploads/`. */
  prefix?: string;
  /** The size of the parts to store, each held in memory while it arrives. Defaults to `8mb`. */
  partSize?: settings.Size;
}

const SWEEP_EVERY = 3_600_000;

class ResumableUploads {
  readonly limit: number;
  private readonly partSize: number;
  private readonly expires: number;
  private readonly finishing = new Map<string, Promise<void>>();
  private swept = 0;

  constructor(private readonly options: ResumableUploadOptions) {
    const { limit, partSize = '8mb', expires = '24h' } = options;
    this.limit = settings.toBytes(limit, 'resumableUploads() limit');
    this.partSize = settings.toBytes(partSize, 'resumableUploads() partSize');
    this.expires = settings.toMilliseconds(
      expires,
      'resumableUploads() expires',
    );
  }

  async start(asked: NewUpload, body: Upload): Promise<UploadProgress> {
    if (asked.size > this.limit) {
      throw new HttpError(413, `A file can have ${this.limit} bytes at most.`);
    }
    await this.options.accept?.(asked);
    const store = this.store();
    this.sweep(store);
    const started = await store.create({ ...asked, done: false });
    return body.contentType === PATCH_TYPE || asked.size === 0
      ? this.receive(started, body)
      : started;
  }

  async find(id: string): Promise<UploadProgress> {
    const found = await this.store().find(id);
    if (found === undefined || this.expiryOf(id) <= Date.now()) {
      throw notFound('There is no such upload, or it has expired.');
    }
    return found;
  }

  async finish(progress: UploadProgress): Promise<void> {
    const { id, offset, size, metadata, done } = progress;
    if (done || offset < size) {
      return;
    }
    let work = this.finishing.get(id);
    if (work === undefined) {
      const store = this.store();
      const stream = (): AsyncIterable<Uint8Array> => store.read(progress);
      work = Promise.resolve(
        this.options.finished({ id, size, metadata, stream }),
      )
        .then(() => store.finish(progress))
        .finally(() => this.finishing.delete(id));
      this.finishing.set(id, work);
    }
    await work;
  }

  async receive(from: UploadProgress, body: Upload): Promise<UploadProgress> {
    const { id, size } = from;
    const store = this.store();
    let { offset } = from;
    for await (const part of partsOf(body, this.partSize)) {
      if (offset + part.byteLength > size) {
        throw new HttpError(413, `The file was to have ${size} bytes.`);
      }
      await store.add(id, offset, part);
      offset += part.byteLength;
    }
    const progress = await store.find(id);
    if (progress === undefined) {
      throw notFound('The upload was deleted.');
    }
    await this.finish(progress);
    return progress;
  }

  async delete(id: string): Promise<void> {
    await this.find(id);
    await this.store().delete(id);
  }

  headers({ id, offset, done }: UploadProgress): Record<string, string> {
    return {
      'tus-resumable': TUS_VERSION,
      'upload-offset': String(offset),
      ...(done
        ? {}
        : { 'upload-expires': new Date(this.expiryOf(id)).toUTCString() }),
    };
  }

  private store(): PartStore {
    const { storage, prefix = 'uploads/' } = this.options;
    return new PartStore(storage(), prefix);
  }

  private expiryOf(id: string): number {
    return startOf(id) + this.expires;
  }

  private sweep(store: PartStore): void {
    const now = Date.now();
    if (now - this.swept < SWEEP_EVERY) {
      return;
    }
    this.swept = now;
    const log = inject(Logger).child('uploads');
    store.deleteOlderThan(now - this.expires).catch((error: unknown) => {
      log.error('Could not delete expired uploads', { err: error });
    });
  }
}

async function* partsOf(
  body: Upload,
  size: number,
): AsyncGenerator<Uint8Array> {
  let chunks: Uint8Array[] = [];
  let held = 0;
  let failure: { readonly error: unknown } | undefined;
  try {
    for await (const chunk of body) {
      chunks.push(chunk);
      held += chunk.byteLength;
      if (held >= size) {
        yield Buffer.concat(chunks);
        chunks = [];
        held = 0;
      }
    }
  } catch (error) {
    failure = { error };
  }
  if (held > 0) {
    yield Buffer.concat(chunks);
  }
  if (failure !== undefined) {
    throw failure.error;
  }
}

/**
 * Routes for uploads that go on where they stopped when the connection drops
 * or the browser is closed, by the [tus](https://tus.io) protocol. Use them
 * with a client such as `tus-js-client` or Uppy.
 *
 * ```ts
 * provideRoutes(
 *   resumableUploads('/uploads', {
 *     storage: () => inject(Storage),
 *     limit: '5gb',
 *     middleware: [authenticated()],
 *     finished: async ({ id, metadata, stream }) => {
 *       await inject(Storage).put(`videos/${id}`, stream(), {
 *         contentType: metadata.filetype,
 *       });
 *     },
 *   }),
 * );
 * ```
 */
export function resumableUploads(
  path: string,
  options: ResumableUploadOptions,
): RouteTree {
  const uploads = new ResumableUploads(options);
  const { limit } = uploads;
  const settled = { middleware: options.middleware ?? [], hidden: true };
  return routes(path, settled, (r) => [
    r.options('/', { handler: () => capabilities(limit) }),
    r.post('/', {
      body: upload({ limit }),
      handler: (context) => create(uploads, context),
    }),
    r.get('/:id', { handler: (context) => progressOf(uploads, context) }),
    r.patch('/:id', {
      body: upload({ limit, types: [PATCH_TYPE] }),
      handler: (context) => append(uploads, context),
    }),
    r.delete('/:id', {
      handler: async ({ request, params }) => {
        checkVersion(request);
        await uploads.delete(params.id);
        return reply(204, undefined, { 'tus-resumable': TUS_VERSION });
      },
    }),
  ]);
}

interface WithRequest {
  readonly request: HttpRequest;
}

interface WithId extends WithRequest {
  readonly params: { readonly id: string };
}

interface WithBody extends WithRequest {
  readonly body: Upload;
}

function capabilities(limit: number): Reply<undefined, 204> {
  return reply(204, undefined, {
    'tus-resumable': TUS_VERSION,
    'tus-version': TUS_VERSION,
    'tus-extension': 'creation,creation-with-upload,termination,expiration',
    'tus-max-size': String(limit),
  });
}

async function create(
  uploads: ResumableUploads,
  { request, body }: WithBody,
): Promise<Reply<undefined, 201>> {
  checkVersion(request);
  const size = numberFrom(request, 'Upload-Length');
  const metadata = metadataFrom(request);
  const started = await uploads.start({ size, metadata }, body);
  return reply(201, undefined, {
    ...uploads.headers(started),
    location: `${request.path.replace(/\/$/, '')}/${started.id}`,
  });
}

async function progressOf(
  uploads: ResumableUploads,
  { request, params }: WithId,
): Promise<Reply<undefined, 200>> {
  checkVersion(request);
  const found = await uploads.find(params.id);
  await uploads.finish(found);
  return reply(200, undefined, {
    ...uploads.headers(found),
    ...metadataText(found.metadata),
    'upload-length': String(found.size),
    'cache-control': 'no-store',
  });
}

async function append(
  uploads: ResumableUploads,
  { request, params, body }: WithBody & WithId,
): Promise<Reply<undefined, 204>> {
  checkVersion(request);
  const found = await uploads.find(params.id);
  if (numberFrom(request, 'Upload-Offset') !== found.offset) {
    throw conflict(`The upload has ${found.offset} bytes so far.`);
  }
  const progress = await uploads.receive(found, body);
  return reply(204, undefined, uploads.headers(progress));
}
