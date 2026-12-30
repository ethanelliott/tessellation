import { stripVTControlCharacters } from 'node:util';

import {
  createApplication,
  provideConfigValues,
  type Provider,
  runCommand,
} from '@tessellation/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { provideDashboard } from '../dashboard.js';
import {
  authenticated,
  jwtAuth,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  sessionAuth,
  signed,
  verifyWebhook,
} from '../index.js';

let out = '';

beforeEach(() => {
  out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    out += stripVTControlCharacters(String(text));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SOUND = {
  securityHeaders: {
    hsts: '180d',
    contentSecurityPolicy: "default-src 'none'",
  },
  rateLimits: { global: { limit: 600 } },
};

async function doctor(
  http: Record<string, unknown>,
  providers: Provider[] = [],
  config: Record<string, unknown> = {},
): Promise<string[]> {
  await using app = createApplication({
    providers: [
      provideConfigValues({ http, ...config }),
      ...providers,
      provideHttp({ prefix: '/api' }),
    ],
  });
  const code = await runCommand(app, ['doctor']);
  const found = out.split('\n').filter((line) => /^ {2}[!✗]/u.test(line));
  expect(code).toBe(found.some((line) => line.includes('✗')) ? 1 : 0);
  return found.map((line) => line.trim());
}

describe('doctor, with provideHttp()', () => {
  it('finds nothing with sound settings', async () => {
    expect(await doctor(SOUND)).toEqual([]);
  });

  it('advises on what is off by default', async () => {
    expect(await doctor({ requestTimeout: 0 })).toEqual([
      expect.stringContaining('! Browsers may still try plain HTTP first'),
      expect.stringContaining('! There is no content security policy'),
      expect.stringContaining('! One client can send any number of requests'),
      expect.stringContaining('! Requests can run forever'),
    ]);
    out = '';
    expect(
      await doctor({ ...SOUND, securityHeaders: { enabled: false } }),
    ).toEqual([expect.stringContaining('! Security headers are off')]);
  });

  it('refuses settings that are only for development', async () => {
    expect(
      await doctor(
        {
          ...SOUND,
          errors: { stack: true, exposeInternal: true },
          docs: { enabled: true },
          cors: {
            origins: ['*'],
            credentials: true,
            allowAnyOriginWithCredentials: true,
          },
        },
        [provideDashboard()],
        { dashboard: { enabled: true } },
      ),
    ).toEqual([
      expect.stringContaining('✗ Error replies tell clients'),
      expect.stringContaining('✗ Error replies include stack traces'),
      expect.stringContaining('✗ Any website can send requests'),
      expect.stringContaining('! The dashboard is on at /dashboard'),
      expect.stringContaining('documentation at /docs'),
    ]);
  });

  it('finds a route that any website can use as the user', async () => {
    const tree = routes('/', (r) => [
      r.get('/profile', {
        cors: {
          origins: ['*'],
          credentials: true,
          allowAnyOriginWithCredentials: true,
        },
        handler: () => 'ok',
      }),
    ]);

    expect(await doctor(SOUND, [provideRoutes(tree)])).toEqual([
      expect.stringMatching(/^✗ Any website .*\(cors of GET \/api\/profile\)/),
    ]);
  });

  it('refuses a dashboard that anyone can open', async () => {
    const [found] = await doctor(SOUND, [provideDashboard()], {
      dashboard: { enabled: true, localOnly: false },
    });
    expect(found).toMatch(/^✗ The dashboard .* to anyone/);
  });

  it('notices a proxy that is not trusted', async () => {
    const publicUrl = 'https://app.example.com';
    expect(await doctor({ ...SOUND, publicUrl })).toEqual([
      expect.stringContaining('http.trustProxy is 0'),
    ]);
    out = '';
    expect(await doctor({ ...SOUND, publicUrl, trustProxy: 1 })).toEqual([]);
  });

  it('lists routes that change data without asking who is calling', async () => {
    const notes = routes('/notes', (r) => [
      r.get('/', { handler: () => [] }),
      r.post('/', { handler: () => ({}) }),
      r.delete('/:id', {
        middleware: [authenticated()],
        handler: () => ({}),
      }),
      r.put('/file', { middleware: [signed()], handler: () => ({}) }),
      r.post('/paid', {
        middleware: [verifyWebhook({ scheme: 'stripe', secret: 'whsec_1' })],
        handler: () => ({}),
      }),
    ]);
    expect(await doctor(SOUND, [provideRoutes(notes)])).toEqual([
      '! One route changes data without asking who is calling: POST /api/notes.',
    ]);
    expect(out).toContain('no provideAuth()');

    const many = routes('/many', (r) =>
      Array.from({ length: 10 }, (_, index) =>
        r.put(`/${index}`, { handler: () => ({}) }),
      ),
    );
    out = '';
    const [found] = await doctor(SOUND, [provideRoutes(many)]);
    expect(found).toMatch(
      /^! 10 routes change .* PUT \/api\/many\/7, 2 more\.$/,
    );
  });

  it('looks at how callers sign in', async () => {
    const secret = 'a-secret-of-at-least-32-characters';
    expect(
      await doctor(SOUND, [provideAuth(sessionAuth(), jwtAuth({ secret }))]),
    ).toEqual([
      expect.stringContaining('! Sessions are kept in memory'),
      expect.stringContaining('it has no audience (bearer)'),
    ]);
    out = '';
    expect(
      await doctor(SOUND, [provideAuth(jwtAuth({ secret, audience: 'api' }))]),
    ).toEqual([]);
  });
});
