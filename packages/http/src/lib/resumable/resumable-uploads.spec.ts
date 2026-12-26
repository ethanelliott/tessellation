import { randomBytes } from 'node:crypto';
import { type ClientRequest, request as httpRequest } from 'node:http';
import { buffer } from 'node:stream/consumers';

import {
  type Application,
  createApplication,
  LOG_SINK,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { Upload as Client, type UploadOptions } from 'tus-js-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type FinishedUpload,
  forbidden,
  HttpServer,
  type PartStorage,
  provideHttp,
  provideRoutes,
  type ResumableUploadOptions,
  resumableUploads,
} from '../../index.js';
import { testTransports } from '../../test-support/transports.js';

const TRANSPORTS = await testTransports();
const TUS = { 'tus-resumable': '1.0.0' };

const apps: Application[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

class Parts implements PartStorage {
  readonly files = new Map<string, Uint8Array>();
  put = (key: string, content: Uint8Array): Promise<void> => {
    this.files.set(key, content);
    return Promise.resolve();
  };
  get = (key: string): ReturnType<PartStorage['get']> => {
    const content = this.files.get(key);
    return Promise.resolve(
      content && { body: new Blob([Buffer.from(content)]).stream() },
    );
  };
  delete = (key: string): Promise<void> => {
    this.files.delete(key);
    return Promise.resolve();
  };
  async *list(
    prefix: string,
  ): AsyncGenerator<{ key: string; size: number }, void> {
    await Promise.resolve();
    for (const [key, { byteLength }] of [...this.files].sort()) {
      if (key.startsWith(prefix)) {
        yield { key, size: byteLength };
      }
    }
  }
}

describe.each(TRANSPORTS)('resumable uploads over %s', (transport) => {
  async function start(options: Partial<ResumableUploadOptions> = {}): Promise<{
    url: string;
    port: number;
    parts: Parts;
    finished: Map<string, Buffer>;
    seen: Omit<FinishedUpload, 'id' | 'stream'>[];
  }> {
    const parts = new Parts();
    const finished = new Map<string, Buffer>();
    const seen: Omit<FinishedUpload, 'id' | 'stream'>[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { transport, port: 0, host: '127.0.0.1' },
        }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        provideRoutes(
          resumableUploads('/uploads', {
            storage: () => parts,
            limit: '2mb',
            partSize: '64kb',
            finished: async ({ id, stream, ...rest }) => {
              finished.set(id, await buffer(stream()));
              seen.push(rest);
            },
            ...options,
          }),
        ),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const port = app.get(HttpServer).port ?? 0;
    const url = `http://127.0.0.1:${port}/uploads`;
    return { url, port, parts, finished, seen };
  }

  function send(content: Buffer, options: UploadOptions): Promise<Client> {
    return new Promise((resolve, reject) => {
      const client = new Client(content, {
        retryDelays: [0, 0],
        ...options,
        onSuccess: () => resolve(client),
        onError: reject,
      });
      client.start();
    });
  }

  async function create(
    url: string,
    size: number,
    headers: Record<string, string> = {},
  ): Promise<string> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...TUS, 'upload-length': String(size), ...headers },
    });
    expect(response.status).toBe(201);
    return new URL(response.headers.get('location') ?? '', url).href;
  }

  function patch(url: string, offset: number, body: string): Promise<Response> {
    return fetch(url, {
      method: 'PATCH',
      headers: {
        ...TUS,
        'upload-offset': String(offset),
        'content-type': 'application/offset+octet-stream',
      },
      body,
    });
  }

  it.each([
    ['at once', {}],
    ['in requests of 100000 bytes', { chunkSize: 100_000 }],
    [
      'with the first bytes in the first request',
      { uploadDataDuringCreation: true },
    ],
  ])('takes a file from tus-js-client %s', async (_how, options) => {
    const { url, parts, finished, seen } = await start();
    const content = randomBytes(500_000);
    const metadata = { filename: 'Žluť.png', filetype: 'image/png' };
    await send(content, { endpoint: url, metadata, ...options });
    expect([...finished.values()].map((file) => file.equals(content))).toEqual([
      true,
    ]);
    expect(seen).toEqual([{ size: 500_000, metadata }]);
    expect(parts.files.size).toBe(1);
  });

  function openPatch(port: number, url: string, size: number): ClientRequest {
    const request = httpRequest({
      port,
      host: '127.0.0.1',
      method: 'PATCH',
      path: new URL(url).pathname,
      headers: {
        ...TUS,
        'upload-offset': '0',
        'content-type': 'application/offset+octet-stream',
        'content-length': String(size),
      },
    });
    request.on('error', () => undefined);
    return request;
  }

  it('goes on where a dropped connection stopped', async () => {
    const { url, port, finished } = await start();
    const content = randomBytes(300_000);
    const uploadUrl = await create(url, content.length);
    const request = openPatch(port, uploadUrl, content.length);
    request.write(content.subarray(0, 100_000));
    await vi.waitFor(async () => {
      expect(await offsetOf(uploadUrl)).toBeGreaterThan(60_000);
    });
    request.destroy();
    await vi.waitFor(async () => {
      expect(await offsetOf(uploadUrl)).toBe(100_000);
    });
    await send(content, { uploadUrl });
    expect([...finished.values()].map((file) => file.equals(content))).toEqual([
      true,
    ]);
  });

  it.each(['ends', 'drops'])(
    'keeps what it finished with when an older request %s',
    async (how) => {
      const reads: string[] = [];
      const { url, port, parts } = await start({
        finished: async ({ stream }) => {
          reads.push(String(await buffer(stream())));
          const before = parts.files.size;
          if (how === 'ends') {
            older.end('!');
          } else {
            older.destroy();
          }
          await vi.waitFor(() =>
            expect(parts.files.size).toBeGreaterThan(before),
          );
          reads.push(String(await buffer(stream())));
        },
      });
      const uploadUrl = await create(url, 5);
      const older = openPatch(port, uploadUrl, 5);
      older.write('evil');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await patch(uploadUrl, 0, 'clean')).status).toBe(204);
      expect(reads).toEqual(['clean', 'clean']);
    },
  );

  it('goes on with parts from before they had names of their own', async () => {
    const { url, parts, finished } = await start();
    const uploadUrl = await create(url, 5);
    const id = uploadUrl.split('/').at(-1) ?? '';
    parts.files.set(`uploads/${id}/${'0'.repeat(16)}`, Buffer.from('cl'));
    expect((await patch(uploadUrl, 2, 'ean')).status).toBe(204);
    expect(finished.get(id)).toEqual(Buffer.from('clean'));
  });

  async function offsetOf(url: string): Promise<number> {
    const response = await fetch(url, { method: 'HEAD', headers: TUS });
    expect(response.status).toBe(200);
    return Number(response.headers.get('upload-offset'));
  }

  it('finishes again after a failure', async () => {
    const tries: string[] = [];
    const { url, parts } = await start({
      finished: ({ id }) => {
        tries.push(id);
        if (tries.length === 1) {
          throw new Error('disk full');
        }
      },
    });
    await send(randomBytes(1000), { endpoint: url });
    expect(tries).toHaveLength(2);
    expect(tries[0]).toBe(tries[1]);
    expect(parts.files.size).toBe(1);
  });

  it('says how far an upload is, and what it is', async () => {
    const { url } = await start();
    const uploadUrl = await create(url, 5, {
      'upload-metadata': `name ${btoa('a')},secret`,
    });
    const patched = await patch(uploadUrl, 0, 'abc');
    expect(patched.status).toBe(204);
    expect(patched.headers.get('upload-offset')).toBe('3');
    const head = await fetch(uploadUrl, { method: 'HEAD', headers: TUS });
    expect(Object.fromEntries(head.headers)).toMatchObject({
      ...TUS,
      'upload-length': '5',
      'upload-offset': '3',
      'upload-metadata': `name ${btoa('a')},secret`,
      'cache-control': 'no-store',
      'upload-expires': expect.stringMatching(/GMT$/),
    });
    const options = await fetch(url, { method: 'OPTIONS' });
    expect(options.status).toBe(204);
    expect(options.headers.get('tus-max-size')).toBe(String(2 * 1024 * 1024));
  });

  it('refuses what does not fit', async () => {
    const { url, finished } = await start({
      accept: ({ metadata }) => {
        if (metadata['filetype'] === 'text/html') {
          throw forbidden('No pages.');
        }
      },
    });
    const uploadUrl = await create(url, 5);
    expect((await patch(uploadUrl, 2, 'abc')).status).toBe(409);
    expect((await patch(uploadUrl, 0, 'abcdef')).status).toBe(413);
    expect((await patch(`${uploadUrl}0`, 0, 'abc')).status).toBe(404);
    const post = (headers: Record<string, string>): Promise<number> =>
      fetch(url, { method: 'POST', headers }).then(({ status }) => status);
    expect(await post({ 'upload-length': '5' })).toBe(412);
    expect(await post(TUS)).toBe(400);
    expect(await post({ ...TUS, 'upload-length': '3000000' })).toBe(413);
    expect(
      await post({
        ...TUS,
        'upload-length': '5',
        'upload-metadata': `filetype ${btoa('text/html')}`,
      }),
    ).toBe(403);
    expect(finished.size).toBe(0);
  });

  it('deletes uploads that are cancelled or too old, and takes empty files', async () => {
    const { url, parts, finished } = await start({ expires: '2h' });
    const cancelled = await create(url, 5);
    await patch(cancelled, 0, 'abc');
    await fetch(cancelled, { method: 'DELETE', headers: TUS });
    expect(parts.files.size).toBe(0);

    const old = await create(url, 5);
    await patch(old, 0, 'abc');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 3 * 3_600_000);
    expect((await patch(old, 3, 'de')).status).toBe(404);
    await create(url, 0);
    expect([...finished.values()]).toEqual([Buffer.alloc(0)]);
    await vi.waitFor(() => expect(parts.files.size).toBe(1));
  });
});
