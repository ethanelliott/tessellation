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
  HealthServer,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  provideHealthServer,
  provideMetrics,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  apiKeyAuth,
  authenticated,
  authorize,
  type AuthStrategy,
  HttpServer,
  jwtAuth,
  type Middleware,
  principal,
  provideAuth,
  provideHttp,
  requirePrincipal,
  requireRoles,
  routes,
  unauthorized,
} from '../../index.js';

const apps: Application[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const server of servers.splice(0)) {
    server.close();
  }
});

const tree = routes('/', (r) => [
  r.get('/public', { handler: () => ({ user: principal()?.id ?? null }) }),
  r.get('/me', {
    middleware: [authenticated()],
    handler: () => requirePrincipal(),
  }),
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
      provideHttp({ routes: [tree], middleware: extra.middleware }),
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

async function get(url: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, { headers });
  return {
    status: response.status,
    headers: response.headers,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON
    body: (await response.json()) as any,
  };
}

function token(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  signer: (data: Buffer) => Buffer,
): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = `${encode(header)}.${encode(claims)}`;
  return `${data}.${signer(Buffer.from(data)).toString('base64url')}`;
}

const SECRET = 'a-long-test-secret-that-is-only-for-tests';
const hs256 = (claims: Record<string, unknown>, alg = 'HS256') =>
  token({ alg, typ: 'JWT' }, claims, (data) =>
    createHmac('sha256', SECRET).update(data).digest(),
  );
const now = () => Math.floor(Date.now() / 1000);
const bearer = (jwt: string) => ({ authorization: `Bearer ${jwt}` });

describe('apiKeyAuth', () => {
  const keys = { ada: 'key-for-ada-0001', grace: 'key-for-grace-002' };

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
          keys: async (key) =>
            key === 'db-key'
              ? { id: 'svc', strategy: 'apiKey', roles: [], claims: {} }
              : undefined,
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
    expect(me.body.claims.sub).toBe('u1');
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
    const reason = async (jwt: string) => {
      const response = await get(`${url}/public`, bearer(jwt));
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(
        'Bearer error="invalid_token"',
      );
      return response.body.detail as string;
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
    // An attacker signs with HS256, using the public key as the HMAC secret.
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

  it('loads keys from a JWKS endpoint and follows rotation', async () => {
    const [publicA, privateA] = rsa();
    const [publicB, privateB] = rsa();
    let published: [string, KeyObject][] = [['a', publicA]];
    let fetches = 0;
    const jwksServer = createServer((_request, response) => {
      fetches += 1;
      const keys = published.map(([kid, key]) => ({
        ...key.export({ format: 'jwk' }),
        kid,
        use: 'sig',
      }));
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ keys }));
    });
    servers.push(jwksServer);
    await new Promise<void>((resolve) =>
      jwksServer.listen(0, '127.0.0.1', resolve),
    );
    const jwksUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/jwks`;
    const { url } = await start([provideAuth(jwtAuth({ jwksUrl }))]);
    const signed = (kid: string, key: KeyObject) =>
      token({ alg: 'RS256', kid }, { sub: kid }, (data) =>
        sign('sha256', data, key),
      );

    expect(
      (await get(`${url}/me`, bearer(signed('a', privateA)))).body.id,
    ).toBe('a');
    expect(
      (await get(`${url}/me`, bearer(signed('a', privateA)))).body.id,
    ).toBe('a');
    expect(fetches).toBe(1);

    // The provider rotates to key b; tokens signed with it are not known yet.
    published = [['b', publicB]];
    const rotated = await get(`${url}/me`, bearer(signed('b', privateB)));
    // Unknown ids refresh at most every 30 seconds, so this one is rejected.
    expect(rotated.status).toBe(401);
    expect(rotated.body.detail).toBe(
      'The token was signed with an unknown key.',
    );
  });
});

describe('custom strategies and contexts', () => {
  it('plugs a custom strategy and an AsyncContext into the same pipeline', async () => {
    // A team's own auth: a signed session header, checked by their code.
    const sessionAuth: AuthStrategy = {
      name: 'session',
      scheme: { type: 'apiKey', in: 'header', name: 'x-session' },
      authenticate(request) {
        const session = request.header('x-session');
        if (session === undefined) return undefined;
        if (!session.startsWith('valid:'))
          throw unauthorized('Session expired.');
        return {
          id: session.slice(6),
          strategy: 'session',
          roles: [],
          claims: {},
        };
      },
    };
    // And their own per-request context, set by middleware.
    const Tenant = new AsyncContext<string>('tenant');
    const resolveTenant: Middleware = (context, next) =>
      Tenant.run(context.request.header('x-tenant') ?? 'default', next);
    const scoped = routes('/scoped', { middleware: [resolveTenant] }, (r) => [
      r.get('/', {
        middleware: [authenticated()],
        handler: async () => {
          await Promise.resolve();
          return { tenant: Tenant.require(), user: requirePrincipal().id };
        },
      }),
    ]);
    const logs: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport: 'node' },
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        provideAuth(
          sessionAuth,
          apiKeyAuth({ keys: { ada: 'key-for-ada-0001' } }),
        ),
        provideHttp({ routes: [scoped, tree] }),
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
    // Strategies are tried in order; the API key still works.
    expect(
      (await get(`${url}/me`, { 'x-api-key': 'key-for-ada-0001' })).body.id,
    ).toBe('ada');
    expect((await get(`${url}/me`, { 'x-session': 'stale' })).body.detail).toBe(
      'Session expired.',
    );

    // Both schemes are documented, and secured routes require one of them.
    const spec = (await (
      await fetch(`${url}/docs/openapi.json`)
    )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON
      .json()) as any;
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

  it('builds strategies from factories in the injection context', async () => {
    const { url } = await start([
      provideAuth(() => apiKeyAuth({ keys: { cfg: 'configured-key-1' } })),
    ]);

    expect(
      (await get(`${url}/me`, { 'x-api-key': 'configured-key-1' })).body.id,
    ).toBe('cfg');
  });
});

describe('request metrics', () => {
  it('records request durations by route pattern when metrics are provided', async () => {
    const { app, url } = await start(
      [provideHealthServer(), provideMetrics({ processMetrics: false })],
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
