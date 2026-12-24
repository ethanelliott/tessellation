import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';

import {
  type Application,
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  authenticated,
  HttpServer,
  jwtSigner,
  oauthLogin,
  type OAuthLoginOptions,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  redirect,
  routes,
  sessionAuth,
  signIn,
} from '../../index.js';

const apps: Application[] = [];
const logs: LogRecord[] = [];

afterEach(async () => {
  logs.length = 0;
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function serve(...providers: Provider[]): Promise<string> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1' },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideHttp(),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return `http://127.0.0.1:${app.injector.get(HttpServer).port}`;
}

interface Tampering {
  readonly claims?: Record<string, unknown>;
  readonly key?: KeyObject;
  readonly answer?: Record<string, unknown>;
  readonly issuer?: string;
}

interface Exchanged {
  readonly form: Record<string, string>;
  readonly authorization: string | undefined;
}

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

interface Fake {
  readonly issuer: string;
  readonly exchanged: Exchanged[];
  readonly authorize: (location: string) => string;
}

async function provider(tampering: Tampering = {}): Promise<Fake> {
  const exchanged: Exchanged[] = [];
  let nonce = '';
  let issuer = '';
  const signer = jwtSigner({ privateKey, keyId: 'k' });
  const forger = jwtSigner({
    privateKey: tampering.key ?? privateKey,
    keyId: 'k',
  });
  issuer = await serve(
    provideRoutes(
      routes('/', (r) => [
        r.get('/.well-known/openid-configuration', {
          handler: () => ({
            issuer: tampering.issuer ?? issuer,
            authorization_endpoint: `${issuer}/authorize?tenant=1`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          }),
        }),
        r.get('/jwks', { handler: () => signer.jwks }),
        r.post('/token', {
          body: z.record(z.string(), z.string()),
          accepts: ['form'],
          handler: ({ body, request }) => {
            exchanged.push({
              form: body,
              authorization: request.header('authorization'),
            });
            return (
              tampering.answer ?? {
                access_token: 'token-1',
                token_type: 'Bearer',
                expires_in: 60,
                id_token: forger.sign({
                  sub: 'g-1',
                  email: 'ada@example.com',
                  iss: issuer,
                  aud: 'client-1',
                  nonce,
                  ...tampering.claims,
                }),
              }
            );
          },
        }),
        r.get('/user', {
          handler: ({ request }) => ({
            id: 7,
            seen: request.header('authorization') ?? '',
          }),
        }),
      ]),
    ),
  );
  return {
    issuer,
    exchanged,
    authorize: (location) => {
      const { searchParams } = new URL(location);
      nonce = searchParams.get('nonce') ?? '';
      const callback = new URL(searchParams.get('redirect_uri') ?? '');
      callback.searchParams.set('code', 'code-1');
      callback.searchParams.set('state', searchParams.get('state') ?? '');
      return callback.pathname + callback.search;
    },
  };
}

interface Visit {
  readonly status: number;
  readonly location: string;
  readonly cookies: string[];
  readonly body: string;
}

type Go = (path: string, cookies?: readonly string[]) => Promise<Visit>;

async function client(
  options: Partial<OAuthLoginOptions>,
  secure = false,
): Promise<Go> {
  const app = await serve(
    provideAuth(sessionAuth({ cookie: { secure: false } })),
    provideRoutes(
      oauthLogin('/login/google', () => ({
        origin: secure ? 'https://app.example.com' : 'http://localhost:3000',
        clientId: 'client-1',
        clientSecret: 's:1',
        onLogin: async ({ claims }) => {
          await signIn({ id: String(claims['sub'] ?? claims['id']), claims });
        },
        ...options,
      })),
      routes('/', (r) => [
        r.get('/me', {
          middleware: [authenticated()],
          handler: () => principal(),
        }),
      ]),
    ),
  );
  return async (path, cookies = []) => {
    const response = await fetch(app + path, {
      redirect: 'manual',
      headers: {
        cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
      },
    });
    return {
      status: response.status,
      location: response.headers.get('location') ?? '',
      cookies: response.headers.getSetCookie(),
      body: await response.text(),
    };
  };
}

async function roundTrip(
  go: Go,
  fake: Fake,
  query = '',
): Promise<{ begun: Visit; ended: Visit }> {
  const begun = await go(`/login/google${query}`);
  const ended = await go(fake.authorize(begun.location), begun.cookies);
  return { begun, ended };
}

describe('oauthLogin()', () => {
  it('signs a user in with OpenID Connect', async () => {
    const fake = await provider();
    const go = await client({
      issuer: fake.issuer,
      parameters: { prompt: 'consent' },
    });

    const { begun, ended } = await roundTrip(
      go,
      fake,
      '?returnTo=/orders%3Fpage=2',
    );
    const sent = Object.fromEntries(new URL(begun.location).searchParams);
    expect(begun.status).toBe(302);
    expect(sent).toMatchObject({
      tenant: '1',
      prompt: 'consent',
      response_type: 'code',
      client_id: 'client-1',
      redirect_uri: 'http://localhost:3000/login/google/callback',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(begun.cookies[0]).toMatch(
      /^oauth-login-google=[\w-]+; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/,
    );

    expect(ended).toMatchObject({
      status: 303,
      location: 'http://localhost:3000/orders?page=2',
    });
    const [{ form, authorization }] = fake.exchanged;
    expect(form).toMatchObject({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: 'http://localhost:3000/login/google/callback',
    });
    expect(
      createHash('sha256').update(form['code_verifier']).digest('base64url'),
    ).toBe(sent['code_challenge']);
    expect(form).not.toHaveProperty('client_secret');
    expect(authorization).toBe(
      `Basic ${Buffer.from('client-1:s%3A1').toString('base64')}`,
    );
    expect(
      ended.cookies.some((cookie) =>
        cookie.startsWith('oauth-login-google=; Max-Age=0'),
      ),
    ).toBe(true);
    const me = await go('/me', ended.cookies);
    expect(JSON.parse(me.body)).toMatchObject({
      id: 'g-1',
      claims: { email: 'ada@example.com' },
    });
  });

  it('signs a user in with a provider that has only endpoints', async () => {
    const fake = await provider({ answer: { access_token: 'token-2' } });
    const seen: unknown[] = [];
    const go = await client({
      endpoints: {
        authorization: `${fake.issuer}/authorize`,
        token: `${fake.issuer}/token`,
        userInfo: `${fake.issuer}/user`,
      },
      scopes: ['user:email'],
      clientSecret: () => Promise.resolve('made'),
      onLogin: (login) => {
        seen.push(login);
        return redirect('/welcome', 302);
      },
    });

    const { begun, ended } = await roundTrip(go, fake);
    expect(new URL(begun.location).searchParams.get('scope')).toBe(
      'user:email',
    );
    expect(ended).toMatchObject({ status: 302, location: '/welcome' });
    expect(fake.exchanged[0].form).toMatchObject({
      client_id: 'client-1',
      client_secret: 'made',
    });
    expect(seen).toEqual([
      {
        claims: { id: 7, seen: 'Bearer token-2' },
        tokens: { accessToken: 'token-2' },
        returnTo: 'http://localhost:3000/',
      },
    ]);
  });

  it.each([
    '//evil.example',
    '/\\evil.example',
    '/%09/evil.example',
    'https://evil.example',
    '/.//evil.example',
  ])('never sends a user from %s to another site', async (returnTo) => {
    const fake = await provider();
    const go = await client({ issuer: fake.issuer });
    const { ended } = await roundTrip(go, fake, `?returnTo=${returnTo}`);
    expect(ended.status).toBe(303);
    expect(new URL(ended.location).origin).toBe('http://localhost:3000');
  });

  it('refuses an answer to a sign-in this browser did not begin', async () => {
    const fake = await provider();
    const go = await client({ issuer: fake.issuer });
    const begun = await go('/login/google');
    const callback = fake.authorize(begun.location);
    const other = await go('/login/google');

    for (const cookies of [[], other.cookies, ['oauth-login-google=nope']]) {
      const refused = await go(callback, cookies);
      expect(refused.status).toBe(400);
      expect(refused.body).toContain('login_expired');
    }
    expect(await go('/login/google/callback')).toMatchObject({ status: 400 });
    expect(fake.exchanged).toHaveLength(0);
  });

  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const failures: [string, Tampering][] = [
    ['for another sign-in', { claims: { nonce: 'other' } }],
    ['for another application', { claims: { aud: 'other' } }],
    [
      'given to another application',
      { claims: { aud: ['client-1', 'other'], azp: 'other' } },
    ],
    ['from another issuer', { claims: { iss: 'https://other.example' } }],
    ['that is too old', { claims: { exp: 1 } }],
    ['signed with another key', { key: other }],
    ['that is missing', { answer: { access_token: 'x' } }],
    ['that comes with an error', { answer: { error: 'invalid_grant' } }],
  ];

  it.each(failures)('refuses an ID token %s', async (_, tampering) => {
    const fake = await provider(tampering);
    const go = await client({ issuer: fake.issuer });
    const { ended } = await roundTrip(go, fake);
    expect(ended.status).toBe(502);
    expect(ended.body).toContain('login_failed');
    expect(ended.body).not.toContain('invalid_grant');
    expect(ended.cookies).toEqual([]);
    const logged = logs.find((record) => record.message === 'Request failed');
    expect(logged?.fields).toMatchObject({
      code: 'login_failed',
      err: { cause: { message: expect.any(String) } },
    });
  });

  it('refuses a provider that claims another issuer', async () => {
    const fake = await provider({ issuer: 'https://other.example' });
    const go = await client({ issuer: fake.issuer });
    expect((await go('/login/google')).status).toBe(502);
  });

  it('gives failures to onFailure', async () => {
    const fake = await provider();
    const go = await client({
      issuer: fake.issuer,
      onFailure: ({ code }) => redirect(`/login?error=${code}`, 303),
    });
    const begun = await go('/login/google');
    const denied = fake
      .authorize(begun.location)
      .replace('code=code-1', 'error=access_denied');
    expect((await go(denied, begun.cookies)).location).toBe(
      '/login?error=login_denied',
    );
    const mixed = `${fake.authorize(begun.location)}&iss=https://other.example`;
    expect((await go(mixed, begun.cookies)).location).toBe(
      '/login?error=login_failed',
    );
    expect(
      logs.filter((record) => record.message === 'Sign-in failed'),
    ).toMatchObject([
      {
        fields: {
          err: {
            cause: { message: 'The answer came from https://other.example.' },
          },
        },
      },
    ]);
  });

  it('ties the cookie to the host over HTTPS', async () => {
    const fake = await provider();
    const go = await client({ issuer: fake.issuer }, true);
    const { cookies } = await go('/login/google');
    expect(cookies[0]).toMatch(/^__Host-oauth-login-google=.*; Secure;/);
  });

  it('checks its options', () => {
    const options = {
      origin: 'https://app.example.com',
      clientId: 'c',
      onLogin: () => undefined,
    };
    const issuer = 'https://id.example.com';
    expect(() => oauthLogin('/login', options)).toThrow(
      'one of issuer or endpoints',
    );
    expect(() =>
      oauthLogin('/login', { ...options, issuer, clientId: '' }),
    ).toThrow('needs a clientId');
    expect(() =>
      oauthLogin('/login', { ...options, issuer, origin: 'app.example.com' }),
    ).toThrow('needs an origin');
    expect(() =>
      oauthLogin('/login', { ...options, issuer: 'http://id.example.com' }),
    ).toThrow('over HTTPS only');
  });
});
