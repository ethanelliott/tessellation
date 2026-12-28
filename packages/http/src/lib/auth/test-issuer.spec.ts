import { runInInjectionContext } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  authenticated,
  jwtAuth,
  type JwtAuthOptions,
  jwtVerifier,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
} from '../../index.js';
import { testClient, type TestIssuer, testIssuer } from '../../testing.js';

const apps: TestApplication[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  issuers: readonly TestIssuer[],
  options: Partial<JwtAuthOptions> = {},
): Promise<(headers: Record<string, string>) => Promise<string>> {
  const app = await createTestApplication({
    providers: [
      provideAuth(
        ...issuers.map(({ url, jwksUrl }, index) =>
          jwtAuth({ name: `jwt${index}`, issuer: url, jwksUrl, ...options }),
        ),
      ),
      provideRoutes(
        routes('/', (r) => [
          r.get('/me', {
            middleware: [authenticated()],
            handler: () => principal().id,
          }),
        ]),
      ),
      provideHttp(),
      ...issuers.map(({ provider }) => provider),
    ],
  });
  apps.push(app);
  return async (headers) => {
    const response = await testClient(app).get('/me', { headers });
    const text = await response.text();
    return response.ok
      ? text
      : `${response.status} ${(JSON.parse(text) as { detail: string }).detail}`;
  };
}

describe('testIssuer()', () => {
  it('signs tokens that the application accepts, without a request', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const issuer = testIssuer({ audience: 'notes' });
    const me = await start([issuer], { audience: 'notes' });

    expect(await me(issuer.bearer({ sub: 'ada' }))).toBe('ada');
    expect(await me(issuer.bearer({ sub: 'bob' }))).toBe('bob');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('signs the tokens that must be refused', async () => {
    const issuer = testIssuer({ audience: 'notes', type: 'at+jwt' });
    const me = await start([issuer], { audience: 'notes', type: 'at+jwt' });
    const sub = 'ada';

    expect(await me(issuer.bearer({ sub }))).toBe('ada');
    expect(await me(issuer.bearer({ sub, aud: 'other' }))).toBe(
      '401 The token audience is not accepted.',
    );
    expect(await me(issuer.bearer({ sub, iss: 'https://evil.test' }))).toBe(
      '401 The token issuer is not accepted.',
    );
    for (const expiresIn of ['-1h', -3_600_000] as const) {
      expect(await me(issuer.bearer({ sub }, { expiresIn }))).toBe(
        '401 The token has expired.',
      );
    }
    expect(await me(issuer.bearer({ sub }, { type: 'JWT' }))).toBe(
      '401 The token type is not accepted.',
    );
    expect(await me(issuer.bearer({ sub }, { algorithm: 'ES384' }))).toBe(
      '401 The token algorithm is not accepted.',
    );
    expect(await me(testIssuer({ audience: 'notes' }).bearer({ sub }))).toBe(
      '401 The token type is not accepted.',
    );
  });

  it.each([
    'ES256',
    'ES384',
    'ES512',
    'EdDSA',
    'PS256',
    'PS384',
    'PS512',
    'RS256',
    'RS384',
    'RS512',
  ] as const)('signs with %s', async (algorithm) => {
    const issuer = testIssuer({ algorithm });
    const me = await start([issuer], { algorithms: [algorithm] });

    expect(await me(issuer.bearer({ sub: 'ada' }))).toBe('ada');
  });

  it('refuses the tokens of another issuer with the same address', async () => {
    const issuer = testIssuer();
    const me = await start([issuer]);
    issuer.token({ sub: 'ada' });

    expect(await me(testIssuer().bearer({ sub: 'ada' }))).toBe(
      '401 The token signature is not valid.',
    );
  });

  it('rotates its keys, and keeps publishing the old ones', async () => {
    const issuer = testIssuer();
    const me = await start([issuer]);
    const before = issuer.bearer({ sub: 'ada' });
    expect(await me(before)).toBe('ada');

    issuer.rotate();

    const after = issuer.bearer({ sub: 'ada' });
    expect(await me(after)).toBe('ada');
    expect(await me(before)).toBe('ada');
    const keyId = ({ authorization }: { authorization: string }): unknown =>
      JSON.parse(
        Buffer.from(
          authorization.split(' ')[1].split('.')[0],
          'base64url',
        ).toString(),
      );
    expect(keyId(after)).not.toEqual(keyId(before));
  });

  it('says when the application looks for the keys elsewhere', async () => {
    const issuer = testIssuer();
    const app = await createTestApplication({ providers: [issuer.provider] });
    apps.push(app);
    const verify = jwtVerifier({ jwksUrl: 'https://id.test/keys' });

    await expect(
      runInInjectionContext(app.injector, () =>
        verify(issuer.token({ sub: 'ada' })),
      ),
    ).rejects.toThrow(
      'testIssuer() has no keys at https://id.test/keys, only at https://id.test/.well-known/jwks.json.',
    );
  });

  it('leaves the keys of others to be fetched', async () => {
    const other = testIssuer({ issuer: 'https://other.test' });
    const issuer = testIssuer();
    const fetched = vi.fn(() => Promise.resolve(Response.json({ keys: [] })));
    vi.stubGlobal('fetch', fetched);
    const verify = jwtVerifier({ jwksUrl: other.jwksUrl });
    const app = await createTestApplication({ providers: [issuer.provider] });
    apps.push(app);

    await expect(
      runInInjectionContext(app.injector, () =>
        verify(other.token({ sub: 'ada' })),
      ),
    ).rejects.toThrow('The token was signed with an unknown key.');
    await expect(verify(other.token({ sub: 'ada' }))).rejects.toThrow(
      'The token was signed with an unknown key.',
    );
    expect(fetched).toHaveBeenCalledOnce();
  });
});
