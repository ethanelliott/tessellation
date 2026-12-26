import { createHash } from 'node:crypto';

import {
  type Application,
  createApplication,
  LOG_SINK,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  HttpError,
  HttpServer,
  type MultipartOptions,
  provideHttp,
  provideRoutes,
  routes,
  upload,
  Upload,
} from '../index.js';
import { testTransports } from '../test-support/transports.js';

const BOUNDARY = '----tessellation7MA4YWxkTrZu0gW';
const CONTENT_TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

const FORM = [
  'preamble to ignore',
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="title"',
  '',
  'Holiday photos',
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="photo"; filename="beach \\"1\\".png"',
  'Content-Type: image/png',
  '',
  'PNG\r\n--not-the-boundary\r\nbytes',
  `--${BOUNDARY}`,
  `Content-Disposition: form-data; name="notes"; filename*=UTF-8''r%C3%A9sum%C3%A9.txt`,
  '',
  'skipped',
  `--${BOUNDARY}--`,
  'epilogue',
].join('\r\n');

function uploadOf(
  body: string | Uint8Array,
  chunkSize: number,
  contentType = CONTENT_TYPE,
): Upload {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    for (let at = 0; at < bytes.length; at += chunkSize) {
      yield await Promise.resolve(bytes.subarray(at, at + chunkSize));
    }
  }
  return new Upload(chunks(), {
    contentType,
    length: bytes.length,
    signal: new AbortController().signal,
  });
}

interface ReadPart {
  name: string;
  filename: string | undefined;
  contentType: string;
  text?: string;
}

async function readAll(
  body: Upload,
  options?: MultipartOptions,
  skip: readonly string[] = [],
): Promise<ReadPart[]> {
  const parts: ReadPart[] = [];
  for await (const part of body.parts(options)) {
    const { name, filename, contentType } = part;
    parts.push(
      skip.includes(name)
        ? { name, filename, contentType }
        : { name, filename, contentType, text: await part.text() },
    );
  }
  return parts;
}

async function failure(promise: Promise<unknown>): Promise<HttpError> {
  const error: unknown = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(error instanceof HttpError)) {
    throw new Error(`Expected an HttpError, got ${String(error)}`);
  }
  return error;
}

describe('Upload.parts()', () => {
  it.each([1, 2, 3, 7, 41, 4096])(
    'parses fields and files split into %i-byte chunks',
    async (chunkSize) => {
      expect(await readAll(uploadOf(FORM, chunkSize), {}, ['notes'])).toEqual([
        {
          name: 'title',
          filename: undefined,
          contentType: 'text/plain',
          text: 'Holiday photos',
        },
        {
          name: 'photo',
          filename: 'beach "1".png',
          contentType: 'image/png',
          text: 'PNG\r\n--not-the-boundary\r\nbytes',
        },
        {
          name: 'notes',
          filename: 'résumé.txt',
          contentType: 'application/octet-stream',
        },
      ]);
    },
  );

  it.each([
    'name="title"; filename*=x',
    `name="title"; filename*=iso-8859-1''x`,
    'name="title; filename=x"',
  ])('limits every part read as a field: %s', async (disposition) => {
    const form = [
      `--${BOUNDARY}`,
      `Content-Disposition: form-data; ${disposition}`,
      '',
      'x'.repeat(2048),
      `--${BOUNDARY}--`,
    ].join('\r\n');

    const [part] = await readAll(uploadOf(form, 512));
    expect(part.filename).toBeUndefined();
    await expect(
      readAll(uploadOf(form, 512), { maxFieldSize: '1kb' }),
    ).rejects.toMatchObject({ status: 413, code: 'multipart_too_large' });
  });

  it('skips the rest of a part the handler stops reading', async () => {
    const names: string[] = [];
    for await (const part of uploadOf(FORM, 5).parts()) {
      names.push(part.name);
      const reader = part[Symbol.asyncIterator]();
      await reader.next();
      await reader.return(undefined);
    }
    expect(names).toEqual(['title', 'photo', 'notes']);
  });

  it('drops endless padding after a boundary as it arrives', async () => {
    const padding = ' \t'.repeat(100_000);
    const form = FORM.replaceAll(
      `--${BOUNDARY}\r\n`,
      `--${BOUNDARY}${padding}\r\n`,
    );

    const parts = await readAll(uploadOf(form, 1), {}, ['notes']);

    expect(parts.map(({ name }) => name)).toEqual(['title', 'photo', 'notes']);
  });

  it('streams large files without changing a byte', async () => {
    const file = Buffer.alloc(3 * 1024 * 1024);
    for (let index = 0; index < file.length; index += 1) {
      file[index] = (index * 31) % 251;
    }
    const body = Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="f"; filename="big.bin"\r\n\r\n`,
      ),
      file,
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]);

    const hash = createHash('sha256');
    let chunks = 0;
    for await (const part of uploadOf(body, 65_536).parts()) {
      for await (const chunk of part) {
        hash.update(chunk);
        chunks += 1;
      }
    }
    expect(hash.digest('hex')).toBe(
      createHash('sha256').update(file).digest('hex'),
    );
    expect(chunks).toBeGreaterThan(1);
  });

  it('limits the number of parts and the size of fields', async () => {
    expect(
      (await failure(readAll(uploadOf(FORM, 64), { maxParts: 2 }))).status,
    ).toBe(413);

    const big = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="a"\r\n\r\n${'x'.repeat(2000)}\r\n--${BOUNDARY}--`;
    const tooLarge = await failure(
      readAll(uploadOf(big, 100), { maxFieldSize: '1kb' }),
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.code).toBe('multipart_too_large');
  });

  it('keeps failing after a part fails, instead of misreading the body', async () => {
    const big = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="a"\r\n\r\n${'x'.repeat(2000)}\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="b"\r\n\r\nb\r\n--${BOUNDARY}--`;
    const parts = uploadOf(big, 100).parts({ maxFieldSize: '1kb' });
    const first = await parts.next();
    assertPart(first.value);
    await expect(first.value.text()).rejects.toThrow('too large');
    await expect(parts.next()).rejects.toThrow('too large');
  });

  it.each([
    [
      'a body that ends early',
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="a"\r\n\r\nabc`,
    ],
    [
      'a part without a name',
      `--${BOUNDARY}\r\nContent-Disposition: form-data\r\n\r\nabc\r\n--${BOUNDARY}--`,
    ],
    [
      'a malformed header',
      `--${BOUNDARY}\r\nnot a header\r\n\r\nabc\r\n--${BOUNDARY}--`,
    ],
    ['bytes after a boundary', `--${BOUNDARY}xx\r\n`],
  ])('answers 400 to %s', async (_, body) => {
    const error = await failure(readAll(uploadOf(body, 8)));
    expect(error.status).toBe(400);
    expect(error.code).toBe('invalid_multipart');
  });

  it('answers 415 to other content types and 400 without a boundary', async () => {
    expect(
      (await failure(readAll(uploadOf(FORM, 8, 'application/json')))).status,
    ).toBe(415);
    expect(
      (await failure(readAll(uploadOf(FORM, 8, 'multipart/form-data')))).status,
    ).toBe(400);
    expect(
      await readAll(
        uploadOf(FORM, 8, `multipart/form-data; boundary="${BOUNDARY}"`),
        {},
        ['notes'],
      ),
    ).toHaveLength(3);
  });

  it('refuses headers larger than 16kb', async () => {
    const body = `--${BOUNDARY}\r\nX-Big: ${'a'.repeat(20_000)}\r\n\r\n`;
    expect((await failure(readAll(uploadOf(body, 1024)))).status).toBe(431);
  });
});

function assertPart(
  value: unknown,
): asserts value is { text: () => Promise<string> } {
  if (typeof value !== 'object' || value === null || !('text' in value)) {
    throw new Error('Expected a part');
  }
}

const TRANSPORTS = await testTransports();
const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

describe.each(TRANSPORTS)('Multipart uploads over %s', (transport) => {
  it('streams a browser FormData upload past the body limit', async () => {
    const tree = routes('/photos', (r) => [
      r.post('/', {
        body: upload({ limit: '10mb', types: ['multipart/form-data'] }),
        handler: async ({ body }) => {
          const received: Record<string, string | number> = {};
          for await (const part of body.parts()) {
            received[part.name] =
              part.filename === undefined
                ? await part.text()
                : (await part.bytes()).length;
          }
          return received;
        },
      }),
    ]);
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', bodyLimit: '1kb', transport },
        }),
        provide(LOG_SINK, { useValue: { write: () => undefined } }),
        provideRoutes(tree),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const port = app.injector.get(HttpServer).port ?? 0;

    const form = new FormData();
    form.set('caption', 'Sunset');
    form.set('photo', new Blob([new Uint8Array(2 * 1024 * 1024)]), 'sun.jpg');
    const response = await fetch(`http://127.0.0.1:${port}/photos`, {
      method: 'POST',
      body: form,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      caption: 'Sunset',
      photo: 2 * 1024 * 1024,
    });
  });
});
