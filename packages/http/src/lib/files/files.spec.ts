import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  file,
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
  type RouteTree,
  staticFiles,
} from '../../index.js';
import { testTransports } from '../../test-support/transports.js';
import { FileMemory } from './file-memory.js';
import { parseRange, readFile } from './send-file.js';

const TRANSPORTS = await testTransports();
const MODIFIED = new Date('2026-11-01T12:00:00.000Z');
const BYTES = Buffer.from(
  Array.from({ length: 200_000 }, (_, index) => index % 251),
);

let root: string;
const apps: Application[] = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'static-'));
  const write = (name: string, content: string | Buffer): void => {
    const path = join(root, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
    utimesSync(path, MODIFIED, MODIFIED);
  };
  write('public/index.html', '<h1>home</h1>');
  write('public/app.3f9a.js', 'console.log(1);');
  write('public/docs/index.html', '<h1>docs</h1>');
  write('public/.env', 'SECRET=1');
  write('public/.well-known/security.txt', 'Contact: me');
  write('public/clip.bin', BYTES);
  const bundle = Buffer.from('console.log("bundle");');
  write('public/bundle.js', bundle);
  write('public/bundle.js.br', brotliCompressSync(bundle));
  write('public/bundle.js.gz', gzipSync(bundle));
  write('public/index.html.br', brotliCompressSync('<h1>home</h1>'));
  write('public/naïve résumé.txt', 'unicode');
  write('secret.txt', 'outside');
  symlinkSync(join(root, 'secret.txt'), join(root, 'public/leak.txt'));
  symlinkSync(root, join(root, 'public/up'));
  symlinkSync(join(root, 'secret.txt'), join(root, 'public/app.3f9a.js.gz'));
  symlinkSync('app.3f9a.js', join(root, 'public/alias.js'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(tree: RouteTree, transport: string): Promise<string> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', transport },
        logging: { level: 'error' },
      }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return `http://127.0.0.1:${app.injector.get(HttpServer).port}`;
}

function rawGet(
  url: string,
  path: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(`${url}${path}`, { path }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

describe('parseRange', () => {
  it.each([
    ['bytes=0-9', { start: 0, end: 9 }],
    ['bytes=90-', { start: 90, end: 99 }],
    ['bytes=-10', { start: 90, end: 99 }],
    ['bytes=-500', { start: 0, end: 99 }],
    ['bytes=95-200', { start: 95, end: 99 }],
    ['bytes=100-', 'unsatisfiable'],
    ['bytes=-0', 'unsatisfiable'],
    ['bytes=9-0', undefined],
    ['bytes=0-1,5-6', undefined],
    ['items=0-1', undefined],
    ['bytes=-', undefined],
  ])('reads %s of a 100-byte file', (header, expected) => {
    expect(parseRange(header, 100)).toEqual(expected);
  });
});

async function drain(source: AsyncIterable<Uint8Array>): Promise<number> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
  }
  return total;
}

describe('readFile', () => {
  it('reads a range in chunks, and stops when aborted', async () => {
    const handle = await open(join(root, 'public/clip.bin'));
    try {
      const chunks: Uint8Array[] = [];
      for await (const chunk of readFile(
        handle,
        { start: 10, length: 150_000 },
        new AbortController().signal,
      )) {
        chunks.push(chunk);
      }
      expect(chunks.map((chunk) => chunk.length)).toEqual([
        65_536, 65_536, 18_928,
      ]);
      expect(Buffer.concat(chunks).equals(BYTES.subarray(10, 150_010))).toBe(
        true,
      );

      const controller = new AbortController();
      const stopped: Uint8Array[] = [];
      for await (const chunk of readFile(
        handle,
        { start: 0, length: 150_000 },
        controller.signal,
      )) {
        stopped.push(chunk);
        controller.abort();
      }
      expect(stopped).toHaveLength(1);
    } finally {
      await handle.close();
    }
  });

  it('fails when the file is shorter than its stats said', async () => {
    const handle = await open(join(root, 'public/index.html'));
    try {
      await expect(
        drain(
          readFile(
            handle,
            { start: 0, length: 1000 },
            new AbortController().signal,
          ),
        ),
      ).rejects.toThrow('became shorter');
    } finally {
      await handle.close();
    }
  });
});

describe.each(TRANSPORTS)('Files over %s', (transport) => {
  it('sends a file with its type, length, validators and download name', async () => {
    const url = await start(
      routes('/', (r) => [
        r.get('/report', {
          handler: () =>
            file(join(root, 'public/naïve résumé.txt'), {
              download: true,
              maxAge: 60_000,
            }),
        }),
        r.get('/missing', {
          handler: () => file(join(root, 'public/nothing.txt')),
        }),
      ]),
      transport,
    );

    const response = await fetch(`${url}/report`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('unicode');
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'accept-ranges': 'bytes',
      'last-modified': MODIFIED.toUTCString(),
      'content-disposition': `attachment; filename="na_ve r_sum_.txt"; filename*=UTF-8''na%C3%AFve%20r%C3%A9sum%C3%A9.txt`,
    });
    expect(response.headers.get('etag')).toMatch(/^"[0-9a-z]+-[0-9a-z]+"$/);
    expect(response.headers.get('content-length')).toBe(
      transport === 'node' ? '7' : null,
    );

    const missing = await fetch(`${url}/missing`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'file_not_found' });
  });

  it('answers conditional requests with 304', async () => {
    const url = await start(
      routes('/', (r) => [
        r.get('/clip', { handler: () => file(join(root, 'public/clip.bin')) }),
      ]),
      transport,
    );
    const first = await fetch(`${url}/clip`);
    const etag = first.headers.get('etag') ?? '';
    await first.arrayBuffer();

    const byTag = await fetch(`${url}/clip`, {
      headers: { 'if-none-match': `"other", ${etag}` },
    });
    const byDate = await fetch(`${url}/clip`, {
      headers: { 'if-modified-since': MODIFIED.toUTCString() },
    });
    const stale = await fetch(`${url}/clip`, {
      headers: {
        'if-modified-since': new Date(MODIFIED.getTime() - 1000).toUTCString(),
      },
    });

    expect(byTag.status).toBe(304);
    expect(byTag.headers.get('etag')).toBe(etag);
    expect(await byTag.text()).toBe('');
    expect(byDate.status).toBe(304);
    expect(stale.status).toBe(200);
    expect(Buffer.from(await stale.arrayBuffer()).equals(BYTES)).toBe(true);
  });

  it('sends byte ranges, honouring If-Range', async () => {
    const url = await start(
      routes('/', (r) => [
        r.get('/clip', { handler: () => file(join(root, 'public/clip.bin')) }),
      ]),
      transport,
    );
    const etag = (await fetch(`${url}/clip`, { method: 'HEAD' })).headers.get(
      'etag',
    );

    const middle = await fetch(`${url}/clip`, {
      headers: { range: 'bytes=70000-150000' },
    });
    expect(middle.status).toBe(206);
    expect(middle.headers.get('content-range')).toBe(
      `bytes 70000-150000/${BYTES.length}`,
    );
    expect(
      Buffer.from(await middle.arrayBuffer()).equals(
        BYTES.subarray(70_000, 150_001),
      ),
    ).toBe(true);

    const tail = await fetch(`${url}/clip`, {
      headers: { range: 'bytes=-5', 'if-range': etag ?? '' },
    });
    expect(tail.status).toBe(206);
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(BYTES.subarray(-5));

    const changed = await fetch(`${url}/clip`, {
      headers: { range: 'bytes=0-9', 'if-range': '"stale"' },
    });
    expect(changed.status).toBe(200);
    expect((await changed.arrayBuffer()).byteLength).toBe(BYTES.length);

    const beyond = await fetch(`${url}/clip`, {
      headers: { range: `bytes=${BYTES.length}-` },
    });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe(`bytes */${BYTES.length}`);
  });

  it('answers HEAD with the length and no body', async () => {
    const url = await start(
      routes('/', (r) => [
        r.get('/clip', { handler: () => file(join(root, 'public/clip.bin')) }),
      ]),
      transport,
    );

    const head = await fetch(`${url}/clip`, { method: 'HEAD' });

    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(BYTES.length));
    expect(head.headers.get('content-type')).toBe('application/octet-stream');
    expect(await head.text()).toBe('');
  });

  describe('staticFiles', () => {
    async function serve(
      options: Partial<Parameters<typeof staticFiles>[1]> = {},
    ): Promise<string> {
      return start(
        routes('/', (r) => [
          r.get('/api/health', { handler: () => ({ ok: true }) }),
          staticFiles('/site', { root: join(root, 'public'), ...options }),
        ]),
        transport,
      );
    }

    it('serves files, directory indexes and redirects to the slash', async () => {
      const url = await serve({ maxAge: 3_600_000, immutable: true });

      const script = await fetch(`${url}/site/app.3f9a.js`);
      expect(await script.text()).toBe('console.log(1);');
      expect(script.headers.get('content-type')).toBe(
        'application/javascript; charset=utf-8',
      );
      expect(script.headers.get('cache-control')).toBe(
        'public, max-age=3600, immutable',
      );
      expect(await (await fetch(`${url}/site/`)).text()).toBe('<h1>home</h1>');
      expect(await (await fetch(`${url}/site/docs/`)).text()).toBe(
        '<h1>docs</h1>',
      );
      const bare = await fetch(`${url}/site/docs?x=1`, { redirect: 'manual' });
      expect(bare.status).toBe(301);
      expect(bare.headers.get('location')).toBe('/site/docs/?x=1');
      expect(
        await (
          await fetch(`${url}/site/na%C3%AFve%20r%C3%A9sum%C3%A9.txt`)
        ).text(),
      ).toBe('unicode');
      expect((await fetch(`${url}/api/health`)).status).toBe(200);
    });

    it('answers the same from memory as from disk', async () => {
      const varying = new Set([
        'date',
        'x-request-id',
        'content-length',
        'transfer-encoding',
      ]);
      const answers = async (url: string): Promise<unknown[]> => {
        const path = `${url}/site/bundle.js`;
        const etag = (await fetch(path)).headers.get('etag') ?? '';
        const requests: [string, RequestInit][] = [
          [path, {}],
          [path, { method: 'HEAD' }],
          [path, { headers: { 'if-none-match': etag } }],
          [path, { headers: { range: 'bytes=8-10' } }],
          [path, { headers: { range: 'bytes=900-' } }],
          [path, { headers: { 'accept-encoding': 'gzip' } }],
          [`${url}/site/`, {}],
        ];
        return Promise.all(
          requests.map(async ([target, init]) => {
            const response = await fetch(target, init);
            const headers = [...response.headers].filter(
              ([name]) => !varying.has(name),
            );
            return [response.status, headers, await response.text()];
          }),
        );
      };
      const fromDisk = await answers(
        await serve({ precompressed: true, memory: 0 }),
      );
      const get = vi.spyOn(FileMemory.prototype, 'get');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 60_000);

      try {
        const url = await serve({ precompressed: true });
        await answers(url);
        get.mockClear();
        const fromMemory = await answers(url);

        expect(fromMemory).toEqual(fromDisk);
        expect(get.mock.results.some(({ value }) => value !== undefined)).toBe(
          true,
        );
      } finally {
        get.mockRestore();
        vi.useRealTimers();
      }
    });

    it('sends a file that changed, and stops sending one that is gone', async () => {
      const path = join(root, 'public/changing.txt');
      writeFileSync(path, 'first');
      const url = await serve();
      const read = async (): Promise<string> =>
        (await fetch(`${url}/site/changing.txt`)).text();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 60_000);

      try {
        expect([await read(), await read()]).toEqual(['first', 'first']);
        writeFileSync(path, 'other');
        expect(await read()).toBe('other');
        rmSync(path);
        expect((await fetch(`${url}/site/changing.txt`)).status).toBe(404);
      } finally {
        vi.useRealTimers();
      }
    });

    it('revalidates by default', async () => {
      const url = await serve();

      const response = await fetch(`${url}/site/app.3f9a.js`);

      expect(response.headers.get('cache-control')).toBe('public, max-age=0');
    });

    it.each([
      '/site/../secret.txt',
      '/site/%2e%2e/secret.txt',
      '/site/docs/..%2F..%2Fsecret.txt',
      '/site/%2E%2E%5Csecret.txt',
      '/site/clip.bin%00.txt',
      '/site/.env',
      '/site/%2eenv',
      '/site/nothing.txt',
    ])('does not serve %s', async (path) => {
      const url = await serve();

      const response = await rawGet(url, path);

      expect(response.status).toBe(404);
      const leavesSite = /^\/site\/(\.\.|%2e%2e)\//.test(path);
      expect(response.body).toContain(
        transport === 'bun' && leavesSite
          ? 'route_not_found'
          : 'file_not_found',
      );
    });

    it('follows symlinks only within the directory, unless told otherwise', async () => {
      const url = await serve();

      expect(await (await fetch(`${url}/site/alias.js`)).text()).toBe(
        'console.log(1);',
      );
      expect((await fetch(`${url}/site/leak.txt`)).status).toBe(404);
      expect((await fetch(`${url}/site/up/secret.txt`)).status).toBe(404);
      await apps.splice(0).at(0)?.stop();

      const following = await serve({ followSymlinks: true });
      expect(await (await fetch(`${following}/site/leak.txt`)).text()).toBe(
        'outside',
      );
    });

    it('sends the precompressed file a client accepts, when asked to', async () => {
      const get = async (
        base: string,
        path: string,
        headers: Record<string, string> = {},
      ): Promise<{ response: Response; text: string }> => {
        const response = await fetch(base + path, {
          headers: { 'accept-encoding': 'identity', ...headers },
        });
        return { response, text: await response.text() };
      };
      const url = await serve({ precompressed: true });
      const script = '/site/bundle.js';

      const br = await get(url, script, { 'accept-encoding': 'gzip, br' });
      expect(br.text).toBe('console.log("bundle");');
      expect(Object.fromEntries(br.response.headers)).toMatchObject({
        'content-encoding': 'br',
        'content-type': 'application/javascript; charset=utf-8',
        vary: 'Accept-Encoding',
      });
      const gzip = await get(url, script, { 'accept-encoding': 'gzip' });
      expect(gzip.response.headers.get('content-encoding')).toBe('gzip');
      const plain = await get(url, script);
      expect(plain.text).toBe('console.log("bundle");');
      expect(plain.response.headers.get('content-encoding')).toBeNull();
      expect(plain.response.headers.get('vary')).toBe('Accept-Encoding');

      const tags = [br, gzip, plain].map(
        ({ response }) => response.headers.get('etag') ?? '',
      );
      expect(new Set(tags).size).toBe(3);
      const again = await get(url, script, {
        'accept-encoding': 'br',
        'if-none-match': tags[0],
      });
      expect(again.response.status).toBe(304);
      expect(again.response.headers.get('vary')).toBe('Accept-Encoding');

      const leak = await get(url, '/site/app.3f9a.js', {
        'accept-encoding': 'gzip',
      });
      expect(leak.response.headers.get('content-encoding')).toBeNull();
      const page = await get(url, '/site/', { 'accept-encoding': 'br' });
      expect(page.text).toBe('<h1>home</h1>');
      expect(page.response.headers.get('content-encoding')).toBe('br');
      const off = await get(await serve(), script, {
        'accept-encoding': 'br',
      });
      expect(off.response.headers.get('content-encoding')).toBeNull();
    });

    it('serves .well-known, and dotfiles when allowed', async () => {
      const closed = await serve();
      expect(
        (await fetch(`${closed}/site/.well-known/security.txt`)).status,
      ).toBe(200);
      await apps.splice(0).at(0)?.stop();

      const open = await serve({ dotfiles: true });
      expect(await (await fetch(`${open}/site/.env`)).text()).toBe('SECRET=1');
    });

    it('sends the fallback, uncached, to browsers asking for a page', async () => {
      const url = await serve({ fallback: 'index.html' });

      const page = await fetch(`${url}/site/recipes/12`, {
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
      const asset = await fetch(`${url}/site/missing.png`, {
        headers: { accept: 'image/*' },
      });

      expect(page.status).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-cache');
      expect(await page.text()).toBe('<h1>home</h1>');
      expect(asset.status).toBe(404);
      expect(() =>
        staticFiles('/', {
          root: join(root, 'public'),
          fallback: '../secret.txt',
        }),
      ).toThrow('outside');
    });
  });
});
