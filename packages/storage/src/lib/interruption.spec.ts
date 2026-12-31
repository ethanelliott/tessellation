import { mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  createApplication,
  currentSignal,
  interruptible,
  MetricsRegistry,
  provideConfigValues,
} from '@tessellation/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import {
  type FileContent,
  type FileStorage,
  provideStorage,
  Storage,
  type StorageOptions,
} from '../index.js';
import { type Answer, FakeS3, refused } from '../test-support/fake-s3.js';

const MEGABYTE = 1024 * 1024;
const left = new Error('The client left.');
const never = new Promise<undefined>(() => undefined);
let s3: FakeS3;
let endpoint: string;
let directory: string;

beforeEach(async () => {
  s3 = new FakeS3();
  endpoint = await s3.listen();
  directory = mkdtempSync(join(tmpdir(), 'storage-'));
});

afterEach(() => {
  s3.close();
  rmSync(directory, { recursive: true, force: true });
});

async function start(
  backend: string,
  options: StorageOptions = {},
): Promise<{ files: FileStorage; metrics: () => Promise<string> }> {
  const settings = {
    memory: {},
    local: { directory },
    s3: { bucket: 'files', endpoint },
  }[backend];
  const app = createApplication({
    providers: [
      provideConfigValues({
        storage: { backend, ...settings },
        logging: { level: 'silent' },
      }),
      provideStorage({
        credentials: () => Promise.resolve(s3.credentials),
        ...options,
      }),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return {
    files: app.injector.get(Storage),
    metrics: async () => app.injector.get(MetricsRegistry).render(),
  };
}

async function interrupted(
  work: () => Promise<unknown>,
  after = 50,
): Promise<{ outcome: unknown; tookMs: number }> {
  const client = new AbortController();
  const running = interruptible(client.signal, work).catch(
    (error: unknown) => error,
  );
  await sleep(after);
  const startedAt = performance.now();
  client.abort(left);
  const outcome = await running;
  return { outcome, tookMs: performance.now() - startedAt };
}

async function* stalling(chunks: number): AsyncGenerator<Uint8Array> {
  for (let sent = 0; sent < chunks; sent += 1) {
    yield Buffer.alloc(MEGABYTE, 'new');
  }
  await never;
}

describe.each(['memory', 'local', 's3'])(
  'files in %s inside interruptible()',
  (backend) => {
    it('stop waiting for content, and keep the old file', async () => {
      const { files, metrics } = await start(backend);
      await files.put('a.txt', 'old');
      const { outcome, tookMs } = await interrupted(() =>
        files.put('a.txt', stalling(1)),
      );
      expect(outcome).toBe(left);
      expect(tookMs).toBeLessThan(500);
      expect(await (await files.get('a.txt'))?.text()).toBe('old');
      expect(await metrics()).toMatch(
        /storage_operation_duration_seconds_count\{.*operation="put",outcome="interrupted"\} 1/,
      );
    });

    it('are left alone once the signal has aborted', async () => {
      const { files } = await start(backend);
      await files.put('a.txt', 'old');
      const { outcome } = await interrupted(async () => {
        await sleep(100);
        await files.delete('a.txt');
      });
      expect(outcome).toBe(left);
      expect(await files.stat('a.txt')).toBeDefined();
    });

    it('can be read and written as usual', async () => {
      const { files } = await start(backend);
      const { signal } = new AbortController();
      const contents: FileContent[] = [
        'text',
        new Blob(['blob']),
        Buffer.alloc(9 * MEGABYTE),
      ];
      const sizes = await interruptible(signal, async () => {
        const read: unknown[] = [];
        for (const content of contents) {
          await files.put('a', content);
          read.push((await (await files.get('a'))?.bytes())?.length);
        }
        return read;
      });
      expect(sizes).toEqual([4, 4, 9 * MEGABYTE]);
    });
  },
);

it('leaves nothing behind in the directory', async () => {
  const { files } = await start('local');
  await interrupted(() => files.put('a.txt', stalling(3)));
  expect(await readdir(join(directory, '.tessellation', 'incoming'))).toEqual(
    [],
  );
});

it.each(['local', 's3'])('stops reading a file in %s', async (backend) => {
  const { files } = await start(backend);
  await files.put('large', Buffer.alloc(8 * MEGABYTE));
  const client = new AbortController();
  let bytes = 0;
  const reading = interruptible(client.signal, async () => {
    const file = await files.get('large');
    for await (const chunk of file?.body ?? []) {
      bytes += chunk.length;
      client.abort(left);
      await sleep(1);
    }
  });
  await expect(reading).rejects.toBe(left);
  expect(bytes).toBeLessThan(8 * MEGABYTE);
});

describe('requests to S3 inside interruptible()', () => {
  it('end while the service does not answer, and are not sent again', async () => {
    const { files } = await start('s3');
    s3.failures = [() => never];
    const { outcome, tookMs } = await interrupted(() => files.get('a.txt'));
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(500);
    expect(s3.requests).toHaveLength(1);
  });

  it('end with the same reason on the last try', async () => {
    const { files } = await start('s3');
    vi.spyOn(Math, 'random').mockReturnValue(-0.5);
    onTestFinished(() => void vi.restoreAllMocks());
    const busy = (): Answer => refused(503, 'Busy');
    s3.failures = [busy, busy, busy, () => never];
    const { outcome } = await interrupted(() => files.stat('a.txt'), 200);
    expect(outcome).toBe(left);
    expect(s3.requests).toHaveLength(4);
  });

  it('end while waiting to be sent again', async () => {
    const { files } = await start('s3');
    s3.failures = Array.from({ length: 4 }, () => () => refused(503, 'Busy'));
    const { outcome } = await interrupted(() => files.stat('a.txt'));
    expect(outcome).toBe(left);
    await sleep(500);
    expect(s3.requests).toHaveLength(1);
  });

  it('delete the parts of an upload that was interrupted', async () => {
    const { files } = await start('s3');
    const { outcome } = await interrupted(
      () => files.put('large', stalling(20)),
      300,
    );
    expect(outcome).toBe(left);
    expect(s3.requests.at(0)).toContain('POST');
    await vi.waitFor(() => {
      expect(s3.requests.at(-1)).toContain('DELETE');
      expect(s3.uploads.size).toBe(0);
    });
    expect(s3.objects.size).toBe(0);
  });

  it('delete an upload that was interrupted while it began', async () => {
    const { files } = await start('s3');
    s3.failures = [() => sleep(700, undefined)];
    const { outcome, tookMs } = await interrupted(() =>
      files.put('large', Buffer.alloc(9 * MEGABYTE)),
    );
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(500);
    await vi.waitFor(() => {
      expect(s3.requests.at(-1)).toContain('DELETE');
      expect(s3.uploads.size).toBe(0);
    });
    expect(s3.requests).toHaveLength(2);
  });

  it('finish an upload once all of it has arrived', async () => {
    const { files } = await start('s3');
    const client = new AbortController();
    s3.failures = Array.from({ length: 4 }, () => ({ method, url }) => {
      if (method === 'POST' && url.searchParams.has('uploadId')) {
        client.abort(left);
      }
      return undefined;
    });
    await interruptible(client.signal, () =>
      files.put('large', Buffer.alloc(9 * MEGABYTE)),
    );
    expect(client.signal.aborted).toBe(true);
    expect(s3.objects.get('large')?.content).toHaveLength(9 * MEGABYTE);
  });

  it('do not spoil the credentials that others wait for', async () => {
    const provider = vi.fn(async () => {
      await sleep(200, undefined, { signal: currentSignal() });
      return s3.credentials;
    });
    const { files } = await start('s3', { credentials: provider });
    const first = interrupted(() => files.stat('a.txt'));
    const second = files.stat('a.txt');
    const { outcome, tookMs } = await first;
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(100);
    expect(await second).toBeUndefined();
    expect(provider).toHaveBeenCalledTimes(1);
  });
});
