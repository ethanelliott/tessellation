import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import {
  defineHttpClient,
  inject,
  provideHttpClient,
} from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import {
  apiKeyAuth,
  type AuthStrategy,
  credential,
  jwtAuth,
  jwtSigner,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  withCredential,
} from '../../index.js';
import { type TestClient, testClient } from '../../testing.js';

const secret = 'a-long-test-secret-that-is-only-for-tests';
const Upstream = defineHttpClient('upstream');
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

async function upstream(): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(request.headers.authorization ?? null));
  });
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const cookieAuth: AuthStrategy = {
  name: 'cookie',
  authenticate: (request) => {
    const token = request.cookie('access_token');
    return token === undefined
      ? undefined
      : withCredential(
          { id: 'bo', strategy: 'cookie', roles: [], claims: {} },
          token,
        );
  },
};

const tree = routes('/', (r) => [
  r.get('/forwarded', { handler: async () => inject(Upstream).get('/') }),
  r.get('/optional', {
    handler: () => credential({ optional: true })?.reveal() ?? 'none',
  }),
  r.get('/shown', {
    handler: () => {
      const current = principal();
      return [JSON.stringify(current), inspect(current), String(credential())];
    },
  }),
]);

async function start(): Promise<TestClient> {
  const app = await createTestApplication({
    providers: [
      provideAuth(
        jwtAuth({ secret }),
        cookieAuth,
        apiKeyAuth({ keys: { ada: 'key-for-ada-0001' } }),
      ),
      provideHttpClient(Upstream, {
        baseUrl: await upstream(),
        headers: () => ({ authorization: `Bearer ${credential().reveal()}` }),
      }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  return testClient(app);
}

describe('credential', () => {
  it('passes on the token that authenticated the request', async () => {
    const client = await start();
    const token = jwtSigner({ secret, expiresIn: '1m' }).sign({ sub: 'ada' });
    const other = jwtSigner({ secret, expiresIn: '1m' }).sign({ sub: 'bo' });

    const replies = await Promise.all([
      client.get('/forwarded', {
        headers: { authorization: `bearer ${token}` },
      }),
      client.get('/forwarded', {
        headers: { authorization: `Bearer ${other}` },
      }),
      client.get('/forwarded', { headers: { cookie: 'access_token=abc' } }),
    ]);

    expect(await Promise.all(replies.map(async (one) => one.text()))).toEqual([
      `Bearer ${token}`,
      `Bearer ${other}`,
      'Bearer abc',
    ]);
  });

  it('refuses when nobody is signed in, or with something else', async () => {
    const client = await start();
    const key = { 'x-api-key': 'key-for-ada-0001' };

    const anonymous = await client.get('/forwarded');
    const withKey = await client.get('/forwarded', { headers: key });

    expect(anonymous.status).toBe(401);
    expect(withKey.status).toBe(403);
    expect(await withKey.json()).toMatchObject({
      code: 'credential_not_forwardable',
    });
    for (const headers of [{}, key]) {
      const optional = await client.get('/optional', { headers });
      expect(await optional.text()).toBe('none');
    }
  });

  it('is not part of the principal, and does not print itself', async () => {
    const client = await start();
    const shown = await client.get('/shown', {
      headers: { cookie: 'access_token=very-secret' },
    });

    const text = await shown.text();
    expect(text).toContain('bo');
    expect(text).not.toContain('very-secret');
  });
});
