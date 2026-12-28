import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  type FileOptions,
  type FileSource,
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
  storedFile,
  type StoredFileInfo,
} from '../../index.js';
import { testTransports } from '../../test-support/transports.js';

const TRANSPORTS = await testTransports();
const MODIFIED = new Date('2026-11-01T12:00:00.500Z');
const BYTES = Buffer.from(
  Array.from({ length: 200_000 }, (_, index) => index % 251),
);

interface Stored {
  bytes: Uint8Array;
  etag: string;
  contentType: string;
}

class FakeStorage implements FileSource {
  readonly files = new Map<string, Stored>();
  readonly reads: unknown[] = [];
  closed = 0;
  beforeRead: () => void = () => undefined;

  put(key: string, bytes: Uint8Array, contentType = 'video/mp4'): void {
    const etag = `${this.files.size}-${bytes.length}`;
    this.files.set(key, { bytes, etag, contentType });
  }

  stat(key: string): Promise<StoredFileInfo | undefined> {
    const file = this.files.get(key);
    return Promise.resolve(
      file === undefined
        ? undefined
        : {
            size: file.bytes.length,
            lastModified: MODIFIED,
            contentType: file.contentType,
            etag: file.etag,
          },
    );
  }

  async get(
    key: string,
    { range }: Parameters<FileSource['get']>[1],
  ): ReturnType<FileSource['get']> {
    this.beforeRead();
    this.reads.push(range);
    const info = await this.stat(key);
    const bytes = this.files.get(key)?.bytes ?? new Uint8Array();
    const { start = 0, end = bytes.length - 1 } = range ?? {};
    return info === undefined
      ? undefined
      : { ...info, body: this.read(bytes.subarray(start, end + 1)) };
  }

  private read(bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
      cancel: () => {
        this.closed += 1;
      },
    });
  }
}

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

describe.each(TRANSPORTS)('storedFile() over %s', (transport) => {
  async function serve(
    options?: FileOptions,
  ): Promise<{ url: string; storage: FakeStorage }> {
    const storage = new FakeStorage();
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport },
          logging: { level: 'silent' },
        }),
        provideRoutes(
          routes('/', (r) => [
            r.get('/files/:key', {
              handler: ({ params }) => storedFile(storage, params.key, options),
            }),
          ]),
        ),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const { port } = app.injector.get(HttpServer);
    return { url: `http://127.0.0.1:${port}/files`, storage };
  }

  it('sends the file with what the storage knows about it', async () => {
    const { url, storage } = await serve({ maxAge: '1h' });
    storage.put('clip', BYTES);

    const response = await fetch(`${url}/clip`);

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'video/mp4',
      'cache-control': 'public, max-age=3600',
      'accept-ranges': 'bytes',
      etag: '"0-200000"',
      'last-modified': MODIFIED.toUTCString(),
    });
    expect(response.headers.has('content-disposition')).toBe(false);
    expect(Buffer.from(await response.arrayBuffer()).equals(BYTES)).toBe(true);
  });

  it('reads only the range that is asked for', async () => {
    const { url, storage } = await serve();
    storage.put('clip', BYTES);
    const get = (range: string): Promise<Response> =>
      fetch(`${url}/clip`, { headers: { range } });

    const middle = await get('bytes=70000-150000');
    expect(middle.status).toBe(206);
    expect(middle.headers.get('content-range')).toBe(
      'bytes 70000-150000/200000',
    );
    expect(
      Buffer.from(await middle.arrayBuffer()).equals(
        BYTES.subarray(70_000, 150_001),
      ),
    ).toBe(true);

    const beyond = await get('bytes=200000-');
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe('bytes */200000');
    expect(storage.reads).toEqual([{ start: 70_000, end: 150_000 }]);
  });

  it('answers 304 and HEAD without reading the file', async () => {
    const { url, storage } = await serve();
    storage.put('clip', BYTES);

    const byTag = await fetch(`${url}/clip`, {
      headers: { 'if-none-match': '"0-200000"' },
    });
    const byDate = await fetch(`${url}/clip`, {
      headers: { 'if-modified-since': MODIFIED.toUTCString() },
    });
    const head = await fetch(`${url}/clip`, { method: 'HEAD' });

    expect([byTag.status, byDate.status, head.status]).toEqual([304, 304, 200]);
    expect(head.headers.get('content-length')).toBe('200000');
    expect(storage.reads).toEqual([]);
  });

  it('answers 404 for a file that is not there', async () => {
    const { url } = await serve();

    const response = await fetch(`${url}/none`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'file_not_found' });
  });

  it('answers 500 for a file that is deleted meanwhile, as file() does', async () => {
    const { url, storage } = await serve();
    storage.put('clip', BYTES);
    storage.beforeRead = () => storage.files.delete('clip');

    expect((await fetch(`${url}/clip`)).status).toBe(500);
  });

  it('sends the new file when it is replaced meanwhile', async () => {
    const { url, storage } = await serve();
    storage.put('clip', BYTES);
    storage.beforeRead = () => {
      storage.beforeRead = () => undefined;
      storage.put('clip', Buffer.from('new'));
    };

    const response = await fetch(`${url}/clip`);

    expect(response.headers.get('etag')).toBe('"1-3"');
    expect(await response.text()).toBe('new');
    expect(storage.closed).toBe(1);
  });

  it('gives up on a file that keeps changing', async () => {
    const { url, storage } = await serve();
    let version = 0;
    storage.beforeRead = () => {
      version += 1;
      storage.put('clip', new Uint8Array(version));
    };
    storage.beforeRead();

    expect((await fetch(`${url}/clip`)).status).toBe(500);
    expect(storage.closed).toBe(3);
  });
});

describe('storedFile()', () => {
  const headersFor = async (
    contentType: string,
    options?: FileOptions,
  ): Promise<Readonly<Record<string, string>>> => {
    const storage = new FakeStorage();
    storage.put('clips/7.mp4', BYTES, contentType);
    return (await storedFile(storage, 'clips/7.mp4', options)).headers;
  };

  it.each(['text/html', 'image/svg+xml', 'application/xhtml+xml; charset=x'])(
    'does not run the scripts of an uploaded %s',
    async (type) => {
      expect(await headersFor(type)).toEqual({
        'content-type': type,
        'content-security-policy': 'sandbox',
      });
      expect(await headersFor(type, { contentType: type })).toEqual({
        'content-type': type,
      });
      expect(
        await headersFor(type, {
          headers: { 'Content-Security-Policy': "script-src 'self'" },
        }),
      ).toMatchObject({ 'content-security-policy': "script-src 'self'" });
    },
  );

  it.each<[string, FileOptions, string]>([
    [
      'shown under a name',
      { filename: "Ada's (1) – 100%.mp4" },
      `inline; filename="Ada's (1) _ 100_.mp4"; filename*=UTF-8''Ada%27s%20%281%29%20%E2%80%93%20100%25.mp4`,
    ],
    [
      'downloaded',
      { download: true },
      `attachment; filename="7.mp4"; filename*=UTF-8''7.mp4`,
    ],
    [
      'downloaded under a name',
      { download: true, filename: 'a.mp4' },
      `attachment; filename="a.mp4"; filename*=UTF-8''a.mp4`,
    ],
  ])('can be %s', async (_label, options, disposition) => {
    expect(await headersFor('video/mp4', options)).toEqual({
      'content-type': 'video/mp4',
      'content-disposition': disposition,
    });
  });
});
