import { inject, provideEncryption } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  provideHttp,
  provideRoutes,
  publicUrl,
  routes,
  signed,
  signedUrl,
  type SignedUrlOptions,
  urlFor,
} from '../index.js';
import { type TestClient, testClient } from '../testing.js';

const fileRoutes = routes('/files', { middleware: [signed()] }, (r) => [
  r.get('/:name', {
    name: 'file',
    handler: ({ params, request }) => `${params.name} ${request.queryString}`,
  }),
  r.delete('/:name', { handler: () => 'deleted' }),
]);

class Links {
  make(options: SignedUrlOptions): string {
    return signedUrl('file', options);
  }
  absolute(): string {
    return publicUrl(urlFor('file', { name: 'a' }));
  }
}

async function serving(publicOrigin?: string): Promise<TestClient> {
  const app = await createTestApplication({
    providers: [
      provideEncryption(),
      Links,
      provideRoutes(
        fileRoutes,
        routes('/links', (r) => [
          r.get('/absolute', { handler: () => inject(Links).absolute() }),
          r.post('/', {
            handler: async ({ request }) => {
              const text = Buffer.from(await request.body()).toString();
              return inject(Links).make(JSON.parse(text) as SignedUrlOptions);
            },
          }),
        ]),
      ),
      provideHttp({
        prefix: '/api',
        ...(publicOrigin === undefined ? {} : { publicUrl: publicOrigin }),
      }),
    ],
  });
  onTestFinished(() => app.stop());
  return testClient(app);
}

async function linkTo(
  client: TestClient,
  options: SignedUrlOptions,
): Promise<string> {
  const response = await client.post('/api/links', options);
  return response.text();
}

afterEach(() => vi.useRealTimers());

describe('signedUrl()', () => {
  it('opens the route it is for, unchanged', async () => {
    const client = await serving();
    const url = await linkTo(client, {
      params: { name: 'año 1.pdf' },
      query: { size: 'a4', copy: 2 },
      expiresIn: '1h',
    });

    const response = await client.get(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(
      /^año 1\.pdf size=a4&copy=2&expires=\d+&/,
    );
    expect((await client.fetch(url, { method: 'HEAD' })).status).toBe(200);

    for (const changed of [
      url.replace('1.pdf', '2.pdf'),
      url.replace('a4', 'a3'),
      url.replace(/expires=\d/, 'expires=9'),
      `${url}&size=a3`,
      url.replace(/&signature=.*/, ''),
      '/api/files/a',
    ]) {
      const refused = await client.get(changed);
      expect([changed, refused.status]).toEqual([changed, 403]);
      expect(await refused.json()).toMatchObject({ code: 'invalid_link' });
    }
    expect((await client.delete(url)).status).toBe(403);
  });

  it('works for the method it was made for', async () => {
    const client = await serving();
    const url = await linkTo(client, {
      params: { name: 'a' },
      expiresIn: '1h',
      method: 'DELETE',
    });
    expect(await (await client.delete(url)).text()).toBe('deleted');
    expect((await client.get(url)).status).toBe(403);
  });

  it('expires', async () => {
    const client = await serving();
    const url = await linkTo(client, {
      params: { name: 'a' },
      expiresIn: '1h',
    });
    vi.useFakeTimers({ now: Date.now() + 3_601_000, toFake: ['Date'] });
    const response = await client.get(url);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'expired_link' });
  });
});

describe('publicUrl()', () => {
  it('puts http.publicUrl before a path', async () => {
    const client = await serving('https://example.com');
    expect(await (await client.get('/api/links/absolute')).text()).toBe(
      'https://example.com/api/files/a',
    );
  });

  it('says that http.publicUrl is missing', async () => {
    const client = await serving();
    expect((await client.get('/api/links/absolute')).status).toBe(500);
  });
});
