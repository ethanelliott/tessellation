import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import {
  csrf,
  type CsrfOptions,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  routes,
} from '../index.js';
import { testClient } from '../testing.js';

const tree = routes('/notes', (r) => [
  r.get('/', { handler: () => ({ notes: [] }) }),
  r.post('/', { handler: () => ({ saved: true }) }),
  r.delete('/:id', { handler: () => ({ deleted: true }) }),
]);

let app: TestApplication | undefined;

afterEach(async () => {
  await app?.stop();
  app = undefined;
});

async function statusOf(
  headers: Record<string, string>,
  options: { csrf?: CsrfOptions; method?: string; trustProxy?: number } = {},
): Promise<number> {
  app ??= await createTestApplication({
    providers: [
      provideRoutes(tree),
      provideHttp({ port: 3000 }),
      provideHttpMiddleware(csrf(options.csrf)),
    ],
    config: { http: { trustProxy: options.trustProxy ?? 0 } },
  });
  const response = await testClient(app).fetch('/notes', {
    method: options.method ?? 'POST',
    headers: { host: 'app.example.com', ...headers },
  });
  return response.status;
}

describe('csrf()', () => {
  it('lets reads through from anywhere', async () => {
    expect(
      await statusOf(
        { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' },
        { method: 'GET' },
      ),
    ).toBe(200);
  });

  it('allows same-origin and user-initiated writes, by Fetch Metadata', async () => {
    expect(await statusOf({ 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(await statusOf({ 'sec-fetch-site': 'none' })).toBe(200);
  });

  it('refuses cross-site writes with a problem', async () => {
    app = await createTestApplication({
      providers: [
        provideRoutes(tree),
        provideHttp({ port: 3000 }),
        provideHttpMiddleware(csrf()),
      ],
    });
    const response = await testClient(app).fetch('/notes/1', {
      method: 'DELETE',
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'cross_origin_request',
    });
  });

  it('refuses same-site writes unless allowed', async () => {
    const sibling = { 'sec-fetch-site': 'same-site' };
    expect(await statusOf(sibling)).toBe(403);
    await app?.stop();
    app = undefined;
    expect(await statusOf(sibling, { csrf: { allowSameSite: true } })).toBe(
      200,
    );
  });

  it('allows listed origins', async () => {
    const admin = {
      'sec-fetch-site': 'cross-site',
      origin: 'https://admin.example.com',
    };
    expect(
      await statusOf(admin, {
        csrf: { origins: ['https://admin.example.com'] },
      }),
    ).toBe(200);
    expect(
      await statusOf({ ...admin, origin: 'https://admin.example.com.evil' }),
    ).toBe(403);
  });

  it('falls back to comparing Origin with Host without Fetch Metadata', async () => {
    expect(await statusOf({ origin: 'https://app.example.com' })).toBe(200);
    expect(await statusOf({ origin: 'https://evil.test' })).toBe(403);
    expect(await statusOf({ origin: 'null' })).toBe(403);
  });

  it('uses X-Forwarded-Host only behind trusted proxies', async () => {
    const proxied = {
      host: 'internal:3000',
      origin: 'https://app.example.com',
      'x-forwarded-host': 'app.example.com',
    };
    expect(await statusOf(proxied)).toBe(403);
    await app?.stop();
    app = undefined;
    expect(await statusOf(proxied, { trustProxy: 1 })).toBe(200);
  });

  it('lets clients that send neither header through', async () => {
    expect(await statusOf({})).toBe(200);
  });

  it('rejects origins that are not origins', () => {
    expect(() => csrf({ origins: ['https://example.com/'] })).toThrow(
      'csrf() origins must be origins',
    );
  });
});
