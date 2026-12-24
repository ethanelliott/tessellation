import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  MetricsRegistry,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  defineStorage,
  type FileStorage,
  provideStorage,
  Storage,
  StorageError,
  type StorageOptions,
} from '../index.js';
import { FakeS3, refused } from '../test-support/fake-s3.js';

const MEGABYTE = 1024 * 1024;
const apps: Application[] = [];
let s3: FakeS3;
let endpoint: string;
let directory: string;

beforeEach(async () => {
  s3 = new FakeS3();
  endpoint = await s3.listen();
  directory = mkdtempSync(join(tmpdir(), 'storage-'));
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  s3.close();
  rmSync(directory, { recursive: true, force: true });
});

async function start(
  storage: Record<string, unknown>,
  options: StorageOptions = {},
): Promise<{ app: Application; files: FileStorage }> {
  const app = createApplication({
    providers: [
      provideConfigValues({ storage, logging: { level: 'silent' } }),
      provideStorage(options),
    ],
  });
  apps.push(app);
  await app.start();
  return { app, files: app.injector.get(Storage) };
}

function inS3(settings: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    backend: 's3',
    bucket: 'files',
    endpoint,
    accessKeyId: 'key',
    secretAccessKey: 'secret',
    ...settings,
  };
}

async function* streamed(size: number): AsyncGenerator<Uint8Array> {
  const chunk = Buffer.alloc(MEGABYTE, 'abcdefg');
  for (let sent = 0; sent < size; sent += chunk.length) {
    yield chunk.subarray(0, size - sent);
    await Promise.resolve();
  }
}

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const item of items) {
    found.push(item);
  }
  return found;
}

async function keys(files: FileStorage, prefix?: string): Promise<string[]> {
  const found = await all(files.list(prefix));
  return found.map(({ key }) => key);
}

describe.each(['memory', 'local', 's3', 's3 with a prefix'])(
  'files in %s',
  (kind) => {
    let files: FileStorage;

    beforeEach(async () => {
      const settings: Record<string, Record<string, unknown>> = {
        memory: { backend: 'memory' },
        local: { backend: 'local', directory },
        s3: inS3(),
        's3 with a prefix': inS3({ prefix: 'my app/' }),
      };
      ({ files } = await start(settings[kind] ?? {}));
    });

    it('stores, replaces and deletes', async () => {
      const key = "a folder/b+c&é'(1)!*~<x>.txt";
      expect(await files.get(key)).toBeUndefined();
      expect(await files.stat(key)).toBeUndefined();
      await files.put(key, 'first');
      await files.put(key, 'hello', { contentType: 'text/plain; a="b c"' });
      const found = await files.get(key);
      expect(found).toMatchObject({
        key,
        size: 5,
        contentType: 'text/plain; a="b c"',
        etag: expect.stringMatching(/./),
        lastModified: expect.any(Date),
      });
      expect(await found?.text()).toBe('hello');
      expect(await files.stat(key)).toMatchObject({ key, size: 5 });
      await files.delete(key);
      await files.delete(key);
      expect(await files.get(key)).toBeUndefined();
    });

    it('takes bytes, blobs and streams, and empty files', async () => {
      await files.put('bytes', new Uint8Array([1, 2, 3]));
      expect(await (await files.get('bytes'))?.bytes()).toEqual(
        Buffer.from([1, 2, 3]),
      );
      await files.put('blob', new File(['<b>'], 'b', { type: 'text/html' }));
      expect(await files.stat('blob')).toMatchObject({
        contentType: 'text/html',
      });
      await files.put('empty', '');
      expect(await (await files.get('empty'))?.text()).toBe('');
      const size = 17.5 * MEGABYTE;
      await files.put('large', streamed(size));
      const large = await (await files.get('large'))?.bytes();
      const sent = Buffer.concat(await all(streamed(size)));
      expect(sent.equals(large ?? new Uint8Array())).toBe(true);
    });

    it('reads part of a file', async () => {
      await files.put('digits', '0123456789');
      const middle = await files.get('digits', { range: { start: 2, end: 4 } });
      expect(middle?.size).toBe(10);
      expect(await middle?.text()).toBe('234');
      const rest = await files.get('digits', { range: { start: 7 } });
      expect(await rest?.text()).toBe('789');
      const over = await files.get('digits', { range: { start: 8, end: 99 } });
      expect(await over?.text()).toBe('89');
      for (const range of [
        { start: 10 },
        { start: 3, end: 2 },
        { start: -1 },
      ]) {
        await expect(files.get('digits', { range })).rejects.toThrow(
          RangeError,
        );
      }
    });

    it('lists by prefix, in order', async () => {
      for (const key of ['b/2', 'a', 'b/10', 'bb', 'b/1/x', 'c&d']) {
        await files.put(key, key);
      }
      expect(await keys(files)).toEqual([
        'a',
        'b/1/x',
        'b/10',
        'b/2',
        'bb',
        'c&d',
      ]);
      expect(await keys(files, 'b/')).toEqual(['b/1/x', 'b/10', 'b/2']);
      expect(await keys(files, 'b/1')).toEqual(['b/1/x', 'b/10']);
      expect(await keys(files, 'none/')).toEqual([]);
      const [first] = await all(files.list('b/1/'));
      expect(first).toMatchObject({ size: 5, lastModified: expect.any(Date) });
    });

    it('keeps the old file when an upload fails', async () => {
      await files.put('kept', 'old');
      async function* broken(): AsyncGenerator<Uint8Array> {
        yield* streamed(17 * MEGABYTE);
        throw new Error('cut off');
      }
      await expect(files.put('kept', broken())).rejects.toThrow('cut off');
      expect(await (await files.get('kept'))?.text()).toBe('old');
      expect(await keys(files)).toEqual(['kept']);
      expect(s3.uploads.size).toBe(0);
    });

    it('refuses keys that could reach other files', async () => {
      const wrong = [
        '',
        '/etc/passwd',
        '../up',
        'a/../../b',
        'a//b',
        'a/',
        'a\\b',
        'a\nb',
        './a',
        '.tessellation/details/a',
        'a\uD800',
        'x'.repeat(901),
      ];
      for (const key of wrong) {
        await expect(files.put(key, 'x')).rejects.toThrow('cannot name');
        await expect(files.get(key)).rejects.toThrow('cannot name');
      }
      expect(() => files.list('../')).toThrow('cannot name');
      await expect(
        files.put('a', 'x', { contentType: 'a\r\nb: c' }),
      ).rejects.toThrow('Invalid content type');
    });
  },
);

describe('the local backend', () => {
  it('finds files that something else put there, and leaves nothing behind', async () => {
    const { files } = await start({ directory });
    writeFileSync(join(directory, 'dropped'), 'here');
    expect(await files.stat('dropped')).toMatchObject({
      size: 4,
      contentType: 'application/octet-stream',
    });
    await files.put('mine', 'x');
    expect(await readdir(join(directory, '.tessellation/incoming'))).toEqual(
      [],
    );
    await expect(files.downloadUrl('mine')).rejects.toThrow(
      'need the s3 backend',
    );
  });
});

describe('the s3 backend', () => {
  it('signs URLs to download from and upload to', async () => {
    const { files } = await start(inS3());
    await files.put('a b', 'hello');
    const link = await files.downloadUrl('a b', { filename: "ü 'x'.txt" });
    const download = await fetch(link);
    expect(await download.text()).toBe('hello');
    expect(download.headers.get('content-disposition')).toBe(
      "attachment; filename*=UTF-8''%C3%BC%20%27x%27.txt",
    );
    const url = await files.uploadUrl('new', {
      contentType: 'text/plain',
      size: 3,
      expiresIn: '1m',
    });
    const upload = async (body: string, type: string): Promise<number> => {
      const init = { method: 'PUT', body, headers: { 'content-type': type } };
      return (await fetch(url, init)).status;
    };
    expect(await upload('abcd', 'text/plain')).toBe(403);
    expect(await upload('abc', 'text/html')).toBe(403);
    expect(await upload('abc', 'text/plain')).toBe(200);
    expect((await fetch(link.replace('a%20b', 'new'))).status).toBe(403);
    await expect(files.downloadUrl('a', { expiresIn: '8d' })).rejects.toThrow(
      '7 days',
    );
  });

  it('tries again when the service is busy, and explains refusals', async () => {
    const { app, files } = await start(inS3());
    s3.failures = [
      () => refused(503, 'SlowDown'),
      () => refused(500, 'InternalError'),
    ];
    await files.put('a', 'x');
    expect(s3.requests).toHaveLength(3);

    s3.failures = [() => refused(403, 'AccessDenied')];
    const refusal = await files.get('a').catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(StorageError);
    expect(refusal).toMatchObject({
      code: 'AccessDenied',
      status: 403,
      message: 'The storage service answered AccessDenied: No & never.',
    });
    s3.failures = [() => refused(404, 'NoSuchBucket')];
    await expect(files.get('a')).rejects.toThrow('NoSuchBucket');
    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'storage_operation_duration_seconds_count{storage="storage",operation="get",outcome="failure"} 2',
    );
  });

  it('gives up an upload that fails part way', async () => {
    const { files } = await start(inS3());
    s3.failures = [
      () => undefined,
      ({ url }) =>
        url.searchParams.has('partNumber')
          ? refused(403, 'AccessDenied')
          : undefined,
    ];
    await expect(files.put('a', streamed(40 * MEGABYTE))).rejects.toThrow(
      'AccessDenied',
    );
    expect(s3.uploads.size).toBe(0);

    s3.failures = [
      ...Array.from({ length: 4 }, () => () => undefined),
      () => ({ ...refused(500, 'InternalError'), status: 200 }),
    ];
    await expect(files.put('a', streamed(17 * MEGABYTE))).rejects.toThrow(
      'InternalError',
    );
    expect(await files.get('a')).toBeUndefined();
  });

  it('gets new credentials before the old ones expire', async () => {
    let asked = 0;
    const { files } = await start(
      { backend: 's3', bucket: 'files', endpoint },
      {
        credentials: () => {
          asked += 1;
          s3.credentials = {
            accessKeyId: `key${asked}`,
            secretAccessKey: 'secret',
            sessionToken: 'token+/=',
            expiration: new Date(Date.now() + (asked === 1 ? 0 : 3_600_000)),
          };
          return Promise.resolve(s3.credentials);
        },
      },
    );
    for (const key of ['a', 'b', 'c']) {
      await files.put(key, key);
    }
    expect(asked).toBe(2);
    expect((await fetch(await files.downloadUrl('a'))).status).toBe(200);
  });

  it('gives up on a service that does not answer', async () => {
    const { files } = await start(
      inS3({ endpoint: 'http://127.0.0.1:1', timeout: 100 }),
    );
    await expect(files.stat('a')).rejects.toMatchObject({
      code: 'Unreachable',
    });
  });

  it('does not start without a bucket or credentials', async () => {
    await expect(start({ backend: 's3' })).rejects.toThrow('needs a bucket');
    await expect(start({ backend: 's3', bucket: 'files' })).rejects.toThrow(
      'needs accessKeyId',
    );
  });
});

describe('defineStorage', () => {
  it('keeps storages apart', async () => {
    const Backups = defineStorage('backups');
    const app = createApplication({
      providers: [
        provideConfigValues({ logging: { level: 'silent' } }),
        provideStorage({ backend: 'memory' }),
        provideStorage(Backups, { backend: 'memory' }),
      ],
    });
    apps.push(app);
    await app.start();
    await app.injector.get(Backups).put('a', 'x');
    expect(await app.injector.get(Storage).get('a')).toBeUndefined();
  });
});
