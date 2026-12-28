import {
  createHmac,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  type Application,
  AsyncContext,
  createApplication,
  currentActor,
  HealthServer,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  provideHealthServer,
  provideMetrics,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acceptAuth,
  apiKeyAuth,
  authenticated,
  authorize,
  type AuthStrategy,
  forMethods,
  HttpServer,
  jwtAuth,
  jwtVerifier,
  type Middleware,
  principal,
  provideAuth,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  requireRoles,
  routes,
  unauthorized,
} from '../../index.js';
import { testClient } from '../../testing.js';

const apps: Application[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const server of servers.splice(0)) {
    server.close();
  }
});

const tree = routes('/', (r) => [
  r.get('/public', {
    handler: () => ({ user: principal({ optional: true })?.id ?? null }),
  }),
  r.get('/me', {
    middleware: [authenticated()],
    handler: () => principal(),
  }),
  r.get('/actor', { handler: () => ({ actor: currentActor() ?? null }) }),
  r.get('/admin', {
    middleware: [requireRoles('admin')],
    handler: () => ({ ok: true }),
  }),
  r.get('/even', {
    middleware: [
      authorize((p) => p.id.length % 2 === 0, 'Only even-length ids.'),
    ],
    handler: () => ({ ok: true }),
  }),
]);

async function start(
  providers: Provider[],
  extra: { config?: Record<string, unknown>; middleware?: Middleware[] } = {},
): Promise<{ url: string; logs: LogRecord[]; app: Application }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: {
          port: 0,
          host: '127.0.0.1',
          transport: 'node',
          accessLog: true,
        },
        ...extra.config,
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      ...providers,
      provideHttpMiddleware(...(extra.middleware ?? [])),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return {
    url: `http://127.0.0.1:${app.injector.get(HttpServer).port}`,
    logs,
    app,
  };
}

interface ResponseBody {
  id?: string;
  detail?: string;
  claims?: { sub?: unknown };
}

interface Fetched {
  status: number;
  headers: Headers;
  body: ResponseBody;
}

interface OpenApiSpec {
  components: { securitySchemes?: unknown };
  paths: Record<
    string,
    { get: { security?: unknown; responses: Record<string, unknown> } }
  >;
}

async function get(
  url: string,
  headers: Record<string, string> = {},
): Promise<Fetched> {
  const response = await fetch(url, { headers });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as ResponseBody,
  };
}

function token(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  signer: (data: Buffer) => Buffer,
): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = `${encode(header)}.${encode({ exp: now() + 300, ...claims })}`;
  return `${data}.${signer(Buffer.from(data)).toString('base64url')}`;
}

const SECRET = 'a-long-test-secret-that-is-only-for-tests';
const hs256 = (claims: Record<string, unknown>, alg = 'HS256'): string =>
  token({ alg, typ: 'JWT' }, claims, (data) =>
    createHmac('sha256', SECRET).update(data).digest(),
  );
const now = (): number => Math.floor(Date.now() / 1000);
const bearer = (jwt: string): Record<string, string> => ({
  authorization: `Bearer ${jwt}`,
});

describe('apiKeyAuth', () => {
  const keys = { ada: 'key-for-ada-0001', grace: 'key-for-grace-002' };

  it('makes the principal the actor of the audit log', async () => {
    const { url } = await start([
      provideAuth(apiKeyAuth({ keys: { ci: 'k'.repeat(32) } })),
    ]);
    const actor = async (headers: Record<string, string>): Promise<unknown> =>
      (await fetch(`${url}/actor`, { headers })).json();
    expect(await actor({ 'x-api-key': 'k'.repeat(32) })).toEqual({
      actor: { id: 'ci', kind: 'apiKey' },
    });
    expect(await actor({})).toEqual({ actor: null });
  });

  it('authenticates valid keys and lets anonymous requests through', async () => {
    const { url } = await start([
      provideAuth(apiKeyAuth({ keys, roles: { ada: ['admin'] } })),
    ]);

    expect((await get(`${url}/public`)).body).toEqual({ user: null });
    expect(
      (await get(`${url}/public`, { 'x-api-key': keys.grace })).body,
    ).toEqual({
      user: 'grace',
    });
    expect((await get(`${url}/me`, { 'x-api-key': keys.ada })).body).toEqual({
      id: 'ada',
      strategy: 'apiKey',
      roles: ['admin'],
      claims: {},
    });
  });

  it('rejects invalid keys and unauthenticated access to protected routes', async () => {
    const { url } = await start([provideAuth(apiKeyAuth({ keys }))]);

    const invalid = await get(`${url}/public`, { 'x-api-key': 'nope' });
    expect(invalid.status).toBe(401);
    expect(invalid.body.detail).toBe('The API key is not valid.');
    expect((await get(`${url}/me`)).status).toBe(401);
  });

  it('enforces roles and custom checks', async () => {
    const { url } = await start([
      provideAuth(apiKeyAuth({ keys, roles: { ada: ['admin'] } })),
    ]);

    expect((await get(`${url}/admin`, { 'x-api-key': keys.ada })).status).toBe(
      200,
    );
    const forbidden = await get(`${url}/admin`, { 'x-api-key': keys.grace });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.detail).toBe('This requires the role admin.');
    expect((await get(`${url}/even`, { 'x-api-key': keys.grace })).status).toBe(
      403,
    );
    expect((await get(`${url}/even`, { 'x-api-key': keys.ada })).status).toBe(
      403,
    );
  });

  it('supports a lookup function and custom headers', async () => {
    const { url } = await start([
      provideAuth(
        apiKeyAuth({
          header: 'Authorization-Key',
          keys: (key) =>
            Promise.resolve(
              key === 'db-key'
                ? { id: 'svc', strategy: 'apiKey', roles: [], claims: {} }
                : undefined,
            ),
        }),
      ),
    ]);

    expect(
      (await get(`${url}/me`, { 'authorization-key': 'db-key' })).body.id,
    ).toBe('svc');
    expect(
      (await get(`${url}/me`, { 'authorization-key': 'other' })).status,
    ).toBe(401);
  });

  it('tags logs with the principal', async () => {
    const { url, logs } = await start([provideAuth(apiKeyAuth({ keys }))]);

    await get(`${url}/public`, { 'x-api-key': keys.ada });

    expect(
      logs.find((record) => record.message === 'Request')?.fields['principal'],
    ).toBe('ada');
  });
});

describe('jwtAuth', () => {
  it('verifies HS256 tokens and maps claims to a principal', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);

    const me = await get(
      `${url}/me`,
      bearer(hs256({ sub: 'u1', scope: 'read admin', exp: now() + 60 })),
    );

    expect(me.body).toMatchObject({
      id: 'u1',
      strategy: 'bearer',
      roles: ['read', 'admin'],
    });
    expect(me.body.claims?.sub).toBe('u1');
    expect(
      (
        await get(
          `${url}/admin`,
          bearer(hs256({ sub: 'u1', roles: ['admin'] })),
        )
      ).status,
    ).toBe(200);
  });

  it('rejects bad tokens with explanations', async () => {
    const { url } = await start([
      provideAuth(
        jwtAuth({
          secret: SECRET,
          issuer: 'https://id.example.com',
          audience: 'api',
        }),
      ),
    ]);
    const good = {
      sub: 'u1',
      iss: 'https://id.example.com',
      aud: ['api', 'other'],
    };
    const reason = async (jwt: string): Promise<string | undefined> => {
      const response = await get(`${url}/public`, bearer(jwt));
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(
        'Bearer error="invalid_token"',
      );
      return response.body.detail;
    };

    expect((await get(`${url}/me`, bearer(hs256(good)))).status).toBe(200);
    expect(await reason(hs256({ ...good, exp: now() - 60 }))).toBe(
      'The token has expired.',
    );
    expect(await reason(hs256({ ...good, nbf: now() + 60 }))).toBe(
      'The token is not valid yet.',
    );
    expect(
      await reason(hs256({ ...good, iss: 'https://evil.example.com' })),
    ).toBe('The token issuer is not accepted.');
    expect(await reason(hs256({ ...good, aud: 'other' }))).toBe(
      'The token audience is not accepted.',
    );
    expect(await reason(`${hs256(good).slice(0, -4)}AAAA`)).toBe(
      'The token signature is not valid.',
    );
    expect(await reason('not-a-token')).toBe('The token is malformed.');
    expect(await reason(hs256({ iss: good.iss, aud: 'api' }))).toBe(
      'The token has no subject.',
    );
  });

  it('never accepts alg none', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);
    const unsigned = token({ alg: 'none' }, { sub: 'admin' }, () =>
      Buffer.alloc(0),
    );

    expect((await get(`${url}/public`, bearer(unsigned))).body.detail).toBe(
      'The token algorithm is not accepted.',
    );
  });

  it('verifies RSA, RSA-PSS, ECDSA and EdDSA tokens', async () => {
    const cases: [
      string,
      KeyObject,
      KeyObject,
      (data: Buffer, key: KeyObject) => Buffer,
    ][] = [
      ['RS256', ...rsa(), (data, key) => sign('sha256', data, key)],
      [
        'PS256',
        ...rsa(),
        (data, key) =>
          sign('sha256', data, { key, padding: 6, saltLength: 32 }),
      ],
      [
        'ES256',
        ...ec(),
        (data, key) => sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }),
      ],
      ['EdDSA', ...ed(), (data, key) => sign(null, data, key)],
    ];

    for (const [alg, publicKey, privateKey, signer] of cases) {
      const { url } = await start([provideAuth(jwtAuth({ publicKey }))]);
      const jwt = token({ alg }, { sub: alg }, (data) =>
        signer(data, privateKey),
      );

      expect((await get(`${url}/me`, bearer(jwt))).body.id).toBe(alg);
    }
  });

  it('is not fooled by algorithm confusion', async () => {
    const [publicKey] = rsa();
    const { url } = await start([provideAuth(jwtAuth({ publicKey }))]);
    const pem = publicKey.export({ type: 'spki', format: 'pem' });
    const forged = token({ alg: 'HS256' }, { sub: 'admin' }, (data) =>
      createHmac('sha256', pem).update(data).digest(),
    );

    expect((await get(`${url}/public`, bearer(forged))).body.detail).toBe(
      'The token algorithm is not accepted.',
    );
    expect(() => jwtAuth({ publicKey, algorithms: ['HS256'] })).toThrow(
      'HS256 needs a secret',
    );
    expect(() => jwtAuth({ secret: SECRET, publicKey })).toThrow(
      'exactly one of',
    );
  });

  it('rejects a token signed for another kind of key', async () => {
    const [publicKey] = rsa();
    const { url } = await start([provideAuth(jwtAuth({ publicKey }))]);
    const [, ecPrivate] = ec();
    const [, edPrivate] = ed();
    const es256 = token({ alg: 'ES256' }, { sub: 'admin' }, (data) =>
      sign('sha256', data, { key: ecPrivate, dsaEncoding: 'ieee-p1363' }),
    );
    const eddsa = token({ alg: 'EdDSA' }, { sub: 'admin' }, (data) =>
      sign(null, data, edPrivate),
    );

    for (const jwt of [es256, eddsa]) {
      const response = await get(`${url}/me`, bearer(jwt));
      expect(response.status).toBe(401);
      expect(response.body.detail).toBe(
        'The token algorithm does not match the key.',
      );
    }
  });

  it('rejects tokens whose header or claims are not JSON objects', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);
    const part = (text: string): string =>
      Buffer.from(text).toString('base64url');
    const signed = (header: string, claims: string): string => {
      const data = `${part(header)}.${part(claims)}`;
      const signature = createHmac('sha256', SECRET)
        .update(data)
        .digest('base64url');
      return `${data}.${signature}`;
    };

    for (const jwt of [
      signed('[]', '{"sub":"ada"}'),
      signed('{"alg":"HS256"', '{"sub":"ada"}'),
      signed('{"alg":"HS256"}', '"ada"'),
      signed('{"alg":"HS256"}', 'null'),
    ]) {
      const response = await get(`${url}/public`, bearer(jwt));
      expect(response.status).toBe(401);
      expect(response.body.detail).toBe('The token is malformed.');
    }
  });

  it('treats a request without a bearer token as anonymous', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);

    const anonymous: Record<string, string>[] = [
      {},
      { authorization: 'Basic YWRhOnNlY3JldA==' },
    ];

    for (const headers of anonymous) {
      expect(await get(`${url}/public`, headers)).toMatchObject({
        status: 200,
        body: { user: null },
      });
      expect((await get(`${url}/me`, headers)).status).toBe(401);
    }
  });

  it('rejects tokens with critical header extensions', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);
    const critical = token(
      { alg: 'HS256', typ: 'JWT', crit: ['exp'] },
      { sub: 'ada' },
      (data) => createHmac('sha256', SECRET).update(data).digest(),
    );

    const response = await get(`${url}/me`, bearer(critical));

    expect(response.status).toBe(401);
    expect(response.body.detail).toBe(
      'The token uses critical extensions that are not supported.',
    );
  });

  it('accepts only tokens of the type it asks for', async () => {
    const [publicKey, privateKey] = ec();
    const typed = (typ?: string): Record<string, string> =>
      bearer(
        token({ alg: 'ES256', typ }, { sub: 'ada' }, (data) =>
          sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
        ),
      );
    const { url: untyped } = await start([provideAuth(jwtAuth({ publicKey }))]);
    expect((await get(`${untyped}/me`, typed('logout+jwt'))).status).toBe(200);

    for (const type of ['at+jwt', 'application/AT+JWT']) {
      const { url } = await start([provideAuth(jwtAuth({ publicKey, type }))]);
      for (const typ of ['at+jwt', 'AT+JWT', 'application/at+jwt']) {
        expect((await get(`${url}/me`, typed(typ))).status).toBe(200);
      }
      for (const typ of ['JWT', 'logout+jwt', 'text/at+jwt', undefined]) {
        const refused = await get(`${url}/me`, typed(typ));
        expect(refused.status).toBe(401);
        expect(refused.body.detail).toBe('The token type is not accepted.');
      }
    }
  });

  it('requires an expiry unless told otherwise', async () => {
    const { url } = await start([provideAuth(jwtAuth({ secret: SECRET }))]);
    const forever = hs256({ sub: 'u1', exp: undefined });

    const refused = await get(`${url}/me`, bearer(forever));
    expect(refused.status).toBe(401);
    expect(refused.body.detail).toBe('The token has no expiry.');

    const { url: lenient } = await start([
      provideAuth(jwtAuth({ secret: SECRET, requireExpiration: false })),
    ]);
    expect((await get(`${lenient}/me`, bearer(forever))).body.id).toBe('u1');
  });

  it('refuses tokens issued longer ago than maxAge', async () => {
    const { url } = await start([
      provideAuth(jwtAuth({ secret: SECRET, maxAge: '1h' })),
    ]);
    const reason = async (jwt: string): Promise<string | undefined> =>
      (await get(`${url}/me`, bearer(jwt))).body.detail;

    expect(
      (await get(`${url}/me`, bearer(hs256({ sub: 'u1', iat: now() })))).status,
    ).toBe(200);
    expect(await reason(hs256({ sub: 'u1', iat: now() - 7200 }))).toBe(
      'The token is too old.',
    );
    expect(await reason(hs256({ sub: 'u1' }))).toBe(
      'The token has no issue time.',
    );
  });

  it('holds tokens to the algorithm and curve their key declares', async () => {
    const [rsaPublic, rsaPrivate] = rsa();
    const { url } = await start([
      provideAuth(
        jwtAuth({
          publicKey: { ...rsaPublic.export({ format: 'jwk' }), alg: 'PS256' },
        }),
      ),
    ]);
    const rs256 = token({ alg: 'RS256' }, { sub: 'x' }, (data) =>
      sign('sha256', data, rsaPrivate),
    );
    expect((await get(`${url}/me`, bearer(rs256))).body.detail).toBe(
      'The token algorithm does not match the key.',
    );

    const { publicKey, privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-384',
    });
    const { url: ecUrl } = await start([
      provideAuth(jwtAuth({ publicKey, algorithms: ['ES256', 'ES384'] })),
    ]);
    const sign384 = (alg: string, hash: string): string =>
      token({ alg }, { sub: alg }, (data) =>
        sign(hash, data, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
      );
    expect(
      (await get(`${ecUrl}/me`, bearer(sign384('ES256', 'sha256')))).body
        .detail,
    ).toBe('The token algorithm does not match the key.');
    expect(
      (await get(`${ecUrl}/me`, bearer(sign384('ES384', 'sha384')))).body.id,
    ).toBe('ES384');
  });

  it.each(['issuer', 'audience', 'type'])(
    'refuses undefined for %s, which would turn the check off',
    (option) => {
      const missing = { secret: SECRET, [option]: undefined };
      const message = `jwtAuth() got undefined for ${option}`;

      expect(() => jwtAuth(missing)).toThrow(message);
      expect(() => jwtVerifier(missing)).toThrow(message);
      expect(() => jwtAuth({ secret: SECRET })).not.toThrow();
    },
  );

  it('refuses RSA keys under 2048 bits and JWKS over plain HTTP', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });

    expect(() => jwtAuth({ publicKey })).toThrow(
      'an RSA key needs at least 2048 bits; this one has 1024.',
    );
    expect(() => jwtAuth({ jwksUrl: 'http://auth.example.com/jwks' })).toThrow(
      'over HTTPS only',
    );
    expect(() =>
      jwtAuth({ jwksUrl: 'http://localhost:9000/jwks' }),
    ).not.toThrow();
  });

  it('rejects HMAC secrets shorter than the hash', () => {
    expect(() => jwtAuth({ secret: 'short' })).toThrow(
      'needs a secret of at least 32 bytes for HS256; this one has 5',
    );
    expect(() => jwtAuth({ secret: SECRET, algorithms: ['HS512'] })).toThrow(
      'at least 64 bytes for HS512',
    );
  });

  describe('with a JWKS endpoint', () => {
    const [publicA, privateA] = rsa();
    const [publicB, privateB] = rsa();
    const signed = (kid: string, key: KeyObject): Record<string, string> =>
      bearer(
        token({ alg: 'RS256', kid }, { sub: kid }, (data) =>
          sign('sha256', data, key),
        ),
      );

    interface JwksProvider {
      published: [string, KeyObject][];
      extra: object[];
      failing: boolean;
      fetches: number;
      url: string;
    }

    async function provider(): Promise<JwksProvider> {
      const state: JwksProvider = {
        published: [['a', publicA]],
        extra: [],
        failing: false,
        fetches: 0,
        url: '',
      };
      const server = createServer((_request, response) => {
        state.fetches += 1;
        if (state.failing) {
          response.writeHead(502).end();
          return;
        }
        const keys = state.published.map(([kid, key]) => ({
          ...key.export({ format: 'jwk' }),
          kid,
          use: 'sig',
        }));
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ keys: [...state.extra, ...keys] }));
      });
      servers.push(server);
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
      return state;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('caches keys and refreshes for a rotated key after the cooldown', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const jwks = await provider();
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url })),
      ]);

      expect((await get(`${url}/me`, signed('a', privateA))).body.id).toBe('a');
      expect((await get(`${url}/me`, signed('a', privateA))).body.id).toBe('a');
      expect(jwks.fetches).toBe(1);

      jwks.published = [['b', publicB]];
      vi.setSystemTime(Date.now() + 29_000);
      const early = await get(`${url}/me`, signed('b', privateB));
      expect(early.status).toBe(401);
      expect(early.body.detail).toBe(
        'The token was signed with an unknown key.',
      );
      expect(jwks.fetches).toBe(1);

      vi.setSystemTime(Date.now() + 1_000);
      expect((await get(`${url}/me`, signed('b', privateB))).body.id).toBe('b');
      expect(jwks.fetches).toBe(2);
    });

    it('takes the cooldown from jwksCooldown', async () => {
      const jwks = await provider();
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url, jwksCooldown: 0 })),
      ]);
      await get(`${url}/me`, signed('a', privateA));

      jwks.published = [['b', publicB]];
      expect((await get(`${url}/me`, signed('b', privateB))).body.id).toBe('b');
      await get(`${url}/me`, signed('c', privateB));
      await get(`${url}/me`, signed('c', privateB));
      expect(jwks.fetches).toBe(4);
    });

    it('fetches the keys again after jwksMaxAge', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const jwks = await provider();
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url, jwksMaxAge: 60_000 })),
      ]);
      await get(`${url}/me`, signed('a', privateA));

      vi.setSystemTime(Date.now() + 60_000);
      await get(`${url}/me`, signed('a', privateA));
      expect(jwks.fetches).toBe(1);

      vi.setSystemTime(Date.now() + 1);
      await get(`${url}/me`, signed('a', privateA));
      expect(jwks.fetches).toBe(2);
    });

    it('keeps using cached keys while the endpoint is down, and backs off', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const jwks = await provider();
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url, jwksMaxAge: 60_000 })),
      ]);
      await get(`${url}/me`, signed('a', privateA));

      jwks.failing = true;
      vi.setSystemTime(Date.now() + 61_000);
      const stale = await get(`${url}/me`, signed('a', privateA));
      expect(stale.status).toBe(200);
      expect(jwks.fetches).toBe(2);

      await get(`${url}/me`, signed('a', privateA));
      await get(`${url}/me`, signed('b', privateB));
      expect(jwks.fetches).toBe(2);

      vi.setSystemTime(Date.now() + 30_000);
      jwks.failing = false;
      await get(`${url}/me`, signed('a', privateA));
      expect(jwks.fetches).toBe(3);
    });

    it('answers 503 when no keys could ever be loaded', async () => {
      const jwks = await provider();
      jwks.failing = true;
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url })),
      ]);

      const response = await get(`${url}/me`, signed('a', privateA));

      expect(response.status).toBe(503);
      expect(response.body.detail).toBe(
        'The signing keys could not be loaded.',
      );
    });

    it('skips keys the runtime cannot import', async () => {
      const jwks = await provider();
      jwks.extra = [{ kty: 'EC', crv: 'P-999', x: 'AA', y: 'AA', kid: 'odd' }];
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url })),
      ]);

      expect((await get(`${url}/me`, signed('a', privateA))).body.id).toBe('a');
    });

    it('skips RSA keys under 2048 bits', async () => {
      const weak = generateKeyPairSync('rsa', { modulusLength: 1024 });
      const jwks = await provider();
      jwks.published.push(['weak', weak.publicKey]);
      const { url } = await start([
        provideAuth(jwtAuth({ jwksUrl: jwks.url })),
      ]);

      expect(
        (await get(`${url}/me`, signed('weak', weak.privateKey))).body.detail,
      ).toBe('The token was signed with an unknown key.');
      expect((await get(`${url}/me`, signed('a', privateA))).body.id).toBe('a');
    });

    it('rejects invalid timing options', () => {
      expect(() => jwtAuth({ secret: SECRET, jwksCooldown: 0 })).toThrow(
        'only uses jwksCooldown with jwksUrl',
      );
      expect(() =>
        jwtAuth({ jwksUrl: 'https://id.example.com', jwksMaxAge: -1 }),
      ).toThrow('Invalid jwtAuth() jwksMaxAge -1');
      expect(() =>
        jwtAuth({ jwksUrl: 'https://id.example.com', jwksCooldown: NaN }),
      ).toThrow('Invalid jwtAuth() jwksCooldown NaN');
    });
  });
});

describe('custom strategies and contexts', () => {
  it('plugs a custom strategy and an AsyncContext into the same pipeline', async () => {
    const sessionAuth: AuthStrategy = {
      name: 'session',
      scheme: { type: 'apiKey', in: 'header', name: 'x-session' },
      authenticate(request) {
        const session = request.header('x-session');
        if (session === undefined) {
          return undefined;
        }
        if (!session.startsWith('valid:')) {
          throw unauthorized('Session expired.');
        }
        return {
          id: session.slice(6),
          strategy: 'session',
          roles: [],
          claims: {},
        };
      },
    };
    const Tenant = new AsyncContext<string>('tenant');
    const resolveTenant: Middleware = (context, next) =>
      Tenant.run(context.request.header('x-tenant') ?? 'default', next);
    const scoped = routes('/scoped', { middleware: [resolveTenant] }, (r) => [
      r.get('/', {
        middleware: [authenticated()],
        handler: async () => {
          await Promise.resolve();
          return { tenant: Tenant.require(), user: principal().id };
        },
      }),
    ]);
    const logs: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: {
            port: 0,
            host: '127.0.0.1',
            transport: 'node',
            docs: { enabled: true },
          },
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        provideAuth(
          sessionAuth,
          apiKeyAuth({ keys: { ada: 'key-for-ada-0001' } }),
        ),
        provideRoutes(scoped, tree),
        provideHttp(),
      ],
    });
    apps.push(app);
    await app.start();
    const url = `http://127.0.0.1:${app.injector.get(HttpServer).port}`;

    expect(
      (
        await get(`${url}/scoped`, {
          'x-session': 'valid:sam',
          'x-tenant': 'acme',
        })
      ).body,
    ).toEqual({ tenant: 'acme', user: 'sam' });
    expect(
      (await get(`${url}/me`, { 'x-api-key': 'key-for-ada-0001' })).body.id,
    ).toBe('ada');
    expect((await get(`${url}/me`, { 'x-session': 'stale' })).body.detail).toBe(
      'Session expired.',
    );

    const spec = (await (
      await fetch(`${url}/docs/openapi.json`)
    ).json()) as OpenApiSpec;
    expect(spec.components.securitySchemes).toEqual({
      session: { type: 'apiKey', in: 'header', name: 'x-session' },
      apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    });
    expect(spec.paths['/me'].get.security).toEqual([
      { session: [] },
      { apiKey: [] },
    ]);
    expect(spec.paths['/me'].get.responses['401']).toBeDefined();
    expect(spec.paths['/public'].get.security).toBeUndefined();
  });

  it('takes opted-in credentials only on routes that accept them', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ http: { transport: 'none' } }),
        provideAuth(
          apiKeyAuth({ keys: { ada: 'key-for-ada-0001' }, optIn: true }),
          apiKeyAuth({ name: 'master', header: 'x-master', keys: { bo: 'b' } }),
        ),
        provideRoutes(
          routes('/closed', { middleware: [authenticated()] }, (r) => [
            r.get('/', { handler: () => principal().id }),
          ]),
          routes(
            '/orders',
            {
              middleware: [
                authenticated(),
                forMethods(['GET'], acceptAuth('apiKey')),
              ],
            },
            (r) => [
              r.get('/', { handler: () => principal().id }),
              r.post('/', { handler: () => principal().id }),
            ],
          ),
        ),
        provideHttp({ docs: { enabled: true } }),
      ],
    });
    apps.push(app);
    await app.start();
    const client = testClient(app).withHeaders({
      'x-api-key': 'key-for-ada-0001',
    });

    expect(await (await client.fetch('/orders')).text()).toBe('ada');
    for (const [path, method] of [
      ['/orders', 'POST'],
      ['/closed', 'GET'],
    ] as const) {
      const refused = await client.fetch(path, { method });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        code: 'credentials_not_accepted',
      });
      const other = await testClient(app).fetch(path, {
        method,
        headers: { 'x-master': 'b' },
      });
      expect(await other.text()).toBe('bo');
    }

    const spec = (await (
      await testClient(app).fetch('/docs/openapi.json')
    ).json()) as OpenApiSpec;
    expect(spec.paths['/orders'].get.security).toEqual([
      { apiKey: [] },
      { master: [] },
    ]);
    expect(spec.paths['/closed'].get.security).toEqual([{ master: [] }]);
  });

  it('builds strategies from factories in the injection context', async () => {
    const { url } = await start([
      provideAuth(() => apiKeyAuth({ keys: { cfg: 'configured-key-1' } })),
    ]);

    expect(
      (await get(`${url}/me`, { 'x-api-key': 'configured-key-1' })).body.id,
    ).toBe('cfg');
  });
});

describe('the challenge of a 401 without credentials', () => {
  const apiKey = apiKeyAuth({ keys: { ada: 'key-for-ada-0001' } });
  const jwt = jwtAuth({ secret: SECRET });
  const anonymous = { authenticate: () => undefined };
  const basic: AuthStrategy = {
    ...anonymous,
    name: 'basic',
    scheme: { type: 'http', scheme: 'basic' },
    challenge: 'Basic realm="api"',
  };
  const opaque: AuthStrategy = {
    ...anonymous,
    name: 'opaque',
    scheme: { type: 'http', scheme: 'Bearer' },
  };

  it.each([
    { name: 'a bearer token', strategies: [jwt], challenge: 'Bearer' },
    { name: 'an API key', strategies: [apiKey], challenge: null },
    { name: 'either', strategies: [apiKey, jwt], challenge: 'Bearer' },
    {
      name: 'several schemes',
      strategies: [jwt, opaque, basic],
      challenge: 'Bearer, Basic realm="api"',
    },
  ])('names the schemes for $name', async ({ strategies, challenge }) => {
    const { url } = await start([provideAuth(...strategies)]);

    for (const path of ['/me', '/admin', '/even']) {
      const response = await fetch(url + path);

      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(challenge);
    }
  });

  it('is left out outside of a request', () => {
    expect(() => principal()).toThrow('Authentication is required.');
  });
});

describe('an application without provideAuth()', () => {
  it('does not start when a route needs a signed-in caller', async () => {
    await expect(start([])).rejects.toThrow(
      'GET /me needs a signed-in caller, but nothing signs anyone in, so it would answer 401 to everyone. Add provideAuth() to providers.',
    );
  });
});

describe('request metrics', () => {
  it('records request durations by route pattern when metrics are provided', async () => {
    const { app, url } = await start(
      [
        provideHealthServer(),
        provideMetrics({ processMetrics: false }),
        provideAuth(apiKeyAuth({ keys: {} })),
      ],
      {
        config: { health: { port: 0, host: '127.0.0.1' } },
      },
    );

    await get(`${url}/public`);
    await get(`${url}/public`);
    await fetch(`${url}/no/such/path`);
    const metrics = await (
      await fetch(
        `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}/metrics`,
      )
    ).text();

    expect(metrics).toContain(
      'http_request_duration_seconds_count{method="GET",route="/public",status="200"} 2',
    );
    expect(metrics).toContain(
      'http_request_duration_seconds_count{method="GET",route="(unmatched)",status="404"} 1',
    );
    expect(metrics).toContain('http_requests_in_flight 0');
  });
});

function rsa(): [KeyObject, KeyObject] {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  return [publicKey, privateKey];
}

function ec(): [KeyObject, KeyObject] {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  return [publicKey, privateKey];
}

function ed(): [KeyObject, KeyObject] {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return [publicKey, privateKey];
}
