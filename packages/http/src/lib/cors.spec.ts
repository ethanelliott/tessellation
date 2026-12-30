import type { ConfigValues } from '@tessellation/core';
import { describe, expect, it } from 'vitest';

import { HttpConfig } from './config.js';
import { CorsPolicy } from './cors.js';
import { Reply } from './reply.js';
import { HttpRequest } from './request.js';

class FakeRequest extends HttpRequest {
  readonly path = '/';
  readonly queryString = '';
  readonly remoteAddress = '';
  constructor(
    readonly method: string,
    readonly headers: Record<string, string | undefined>,
  ) {
    super();
  }
  body(): Promise<Uint8Array> {
    return Promise.resolve(new Uint8Array());
  }
}

function corsPolicy(
  cors: NonNullable<ConfigValues<typeof HttpConfig>['cors']>,
): CorsPolicy {
  const result = HttpConfig.schema['~standard'].validate({ cors });
  if (result instanceof Promise || result.issues !== undefined) {
    throw new Error('Invalid CORS settings.');
  }
  return new CorsPolicy(result.value.cors);
}

function headersFor(
  policy: CorsPolicy,
  origin: string,
): Record<string, string> {
  const response = new Reply(200, 'ok');
  const applied = policy.apply(new FakeRequest('GET', { origin }), response);
  expect(response.headers).toEqual({});
  return applied.headers;
}

describe('CorsPolicy', () => {
  it('is off without origins', () => {
    expect(corsPolicy({}).enabled).toBe(false);
    expect(corsPolicy({ origins: [] }).enabled).toBe(false);
    expect(corsPolicy({ origins: ['*'] }).enabled).toBe(true);
  });

  it('allows exact origins and varies on Origin', () => {
    const policy = corsPolicy({ origins: ['https://app.example.com'] });

    expect(headersFor(policy, 'https://app.example.com')).toEqual({
      'access-control-allow-origin': 'https://app.example.com',
      vary: 'Origin',
    });
    expect(headersFor(policy, 'https://evil.example.com')).toEqual({
      vary: 'Origin',
    });
  });

  it('matches subdomain patterns without matching look-alikes', () => {
    const policy = corsPolicy({ origins: ['https://*.example.com'] });
    const allowed = (origin: string): boolean =>
      headersFor(policy, origin)['access-control-allow-origin'] === origin;

    expect(allowed('https://app.example.com')).toBe(true);
    expect(allowed('https://a.b.example.com')).toBe(true);
    expect(allowed('https://example.com')).toBe(false);
    expect(allowed('https://example.com.evil.net')).toBe(false);
    expect(allowed('http://app.example.com')).toBe(false);
    expect(allowed('https://appxexample.com')).toBe(false);
  });

  it('answers * for any origin, but echoes the origin with credentials', () => {
    expect(headersFor(corsPolicy({ origins: ['*'] }), 'https://x.dev')).toEqual(
      {
        'access-control-allow-origin': '*',
      },
    );
    expect(
      headersFor(
        corsPolicy({
          origins: ['*'],
          credentials: true,
          allowAnyOriginWithCredentials: true,
        }),
        'https://x.dev',
      ),
    ).toEqual({
      'access-control-allow-origin': 'https://x.dev',
      'access-control-allow-credentials': 'true',
      vary: 'Origin',
    });
  });

  it('refuses any origin with credentials unless allowed explicitly', () => {
    expect(() => corsPolicy({ origins: ['*'], credentials: true })).toThrow(
      'http.cors allows any origin (*) with credentials',
    );
    expect(() =>
      corsPolicy({ origins: ['https://*.example.com'], credentials: true }),
    ).not.toThrow();
  });

  it('exposes headers', () => {
    const policy = corsPolicy({
      origins: ['*'],
      exposedHeaders: ['x-total', 'etag'],
    });

    expect(
      headersFor(policy, 'https://x.dev')['access-control-expose-headers'],
    ).toBe('x-total, etag');
  });

  it('answers preflight requests', () => {
    const policy = corsPolicy({
      origins: ['https://app.example.com'],
      maxAge: 600_000,
    });
    const preflight = new FakeRequest('OPTIONS', {
      origin: 'https://app.example.com',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, authorization',
    });

    expect(policy.isPreflight(preflight)).toBe(true);
    const response = policy.preflight(preflight, ['GET', 'HEAD', 'POST']);
    expect(response.status).toBe(204);
    expect(response.headers).toEqual({
      'access-control-allow-origin': 'https://app.example.com',
      'access-control-allow-methods': 'GET, HEAD, POST',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-max-age': '600',
      vary: 'Origin, Access-Control-Request-Headers',
    });
  });

  it('uses configured methods and headers in preflights', () => {
    const policy = corsPolicy({
      origins: ['*'],
      methods: ['GET'],
      allowedHeaders: ['content-type'],
    });
    const response = policy.preflight(
      new FakeRequest('OPTIONS', {
        origin: 'https://x.dev',
        'access-control-request-method': 'GET',
      }),
      ['GET', 'POST'],
    );

    expect(response.headers['access-control-allow-methods']).toBe('GET');
    expect(response.headers['access-control-allow-headers']).toBe(
      'content-type',
    );
    expect(response.headers['vary']).toBeUndefined();
  });

  it('rejects preflights from other origins', () => {
    const response = corsPolicy({
      origins: ['https://app.example.com'],
    }).preflight(
      new FakeRequest('OPTIONS', {
        origin: 'https://evil.dev',
        'access-control-request-method': 'GET',
      }),
      ['GET'],
    );

    expect(response.status).toBe(403);
  });

  it('only treats OPTIONS with Origin and a requested method as a preflight', () => {
    const policy = corsPolicy({ origins: ['*'] });

    expect(
      policy.isPreflight(
        new FakeRequest('OPTIONS', { origin: 'https://x.dev' }),
      ),
    ).toBe(false);
    expect(
      policy.isPreflight(
        new FakeRequest('GET', {
          origin: 'x',
          'access-control-request-method': 'GET',
        }),
      ),
    ).toBe(false);
  });
});
