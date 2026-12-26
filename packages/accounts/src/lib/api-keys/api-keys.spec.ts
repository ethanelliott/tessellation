import {
  type Application,
  type AuditEvent,
  provideAudit,
  runInInjectionContext,
} from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import {
  authenticated,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  sessionAuth,
  signIn,
} from '@tessellation/http';
import { createClient } from '@tessellation/http/client';
import { testClient, testFetch } from '@tessellation/http/testing';
import { Database, provideDatabase, sql } from '@tessellation/sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyRoutes,
  type ApiKeys,
  apiKeyTable,
  defineApiKeys,
} from '../../index.js';

const blocked = new Set<string>();
const roles = new Map<string, string[]>();

const Keys = defineApiKeys({
  database: () => app.injector.get(Database),
  prefix: 'harbour',
  scopes: ['orders:read', 'orders:write'],
  owner: (id) =>
    blocked.has(id)
      ? undefined
      : { roles: roles.get(id) ?? [], claims: { plan: 'pro' } },
  maxAge: '90d',
  limit: 3,
});

const keyRoutes = apiKeyRoutes(Keys);

const orderRoutes = routes(
  '/orders',
  { middleware: [authenticated(), Keys.accept()] },
  (r) => [
    r.get('/', {
      middleware: [Keys.accept('orders:read')],
      handler: () => principal(),
    }),
    r.post('/', {
      middleware: [Keys.accept('orders:read', 'orders:write')],
      handler: () => ({ made: true }),
    }),
  ],
);

let app: Application & AsyncDisposable;
let events: AuditEvent[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  blocked.clear();
  roles.clear();
  events = [];
  app = await createTestApplication({
    config: { sqlite: { path: ':memory:' } },
    providers: [
      provideDatabase({ tables: [apiKeyTable] }),
      provideAudit(() => ({
        write: (event) => {
          events.push(event);
          return Promise.resolve();
        },
      })),
      provideHttp({ docs: { enabled: true } }),
      provideAuth(sessionAuth(), Keys.auth()),
      provideRoutes(
        keyRoutes,
        orderRoutes,
        routes('/sign-in', (r) => [
          r.post('/', {
            body: z.object({ id: z.string() }),
            handler: async ({ body }) => {
              await signIn({ id: body.id, roles: [], claims: {} });
              return {};
            },
          }),
        ]),
        routes('/settings', { middleware: [authenticated()] }, (r) => [
          r.get('/', { handler: () => ({}) }),
        ]),
      ),
    ],
  });
  await app.injector.get(Database).query(sql`create table api_keys (
    id text primary key,
    owner_id text not null,
    name text not null,
    hash text not null unique,
    hint text not null,
    scopes text not null,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at text,
    last_used_at text
  )`);
});

afterEach(async () => {
  await app.stop();
  vi.useRealTimers();
});

const DAY = 86_400_000;

async function inApp<T>(
  use: (keys: ApiKeys<'orders:read' | 'orders:write'>) => Promise<T>,
): Promise<T> {
  return runInInjectionContext(app.injector, async () =>
    use(app.injector.get(Keys)),
  );
}

async function call(
  key: string,
  path = '/orders',
  method = 'GET',
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await testClient(app).fetch(path, {
    method,
    headers: { 'x-api-key': key },
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

async function cookieOf(id: string): Promise<string> {
  const response = await testClient(app).fetch('/sign-in', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  return response.headers.getSetCookie().at(0)?.split(';', 1).at(0) ?? '';
}

describe('API keys', () => {
  it('identifies its owner, with the roles the owner has now', async () => {
    const { key, id } = await inApp((keys) =>
      keys.create('ada', { name: 'Reports', scopes: ['orders:read'] }),
    );
    expect(key).toMatch(/^harbour_[\dA-Za-z]{43}$/);
    roles.set('ada', ['admin']);

    expect(await call(key)).toEqual({
      status: 200,
      body: {
        id: 'ada',
        strategy: 'apiKey',
        roles: ['admin'],
        claims: {
          plan: 'pro',
          apiKey: { id, name: 'Reports', scopes: ['orders:read'] },
        },
      },
    });
    blocked.add('ada');
    expect((await call(key)).status).toBe(401);
  });

  it('keeps only a hash of the key', async () => {
    const { key } = await inApp((keys) => keys.create('ada', { name: 'Sync' }));
    const stored = JSON.stringify(
      await app.injector.get(Database).from(apiKeyTable).find(),
    );
    expect(stored).not.toContain(key.slice('harbour_'.length));
    expect(stored).toContain(key.slice(-4));
  });

  it('works only on routes that accept keys, within its scopes', async () => {
    const { key } = await inApp((keys) =>
      keys.create('ada', { name: 'Reports', scopes: ['orders:read'] }),
    );
    expect((await call(key, '/orders', 'POST')).body).toMatchObject({
      status: 403,
      code: 'missing_scope',
      detail: 'The API key lacks orders:write.',
    });
    for (const path of ['/settings', '/api-keys']) {
      expect((await call(key, path)).body).toMatchObject({
        status: 403,
        code: 'credentials_not_accepted',
      });
    }
  });

  it('needs no scopes of someone who signed in', async () => {
    const response = await testClient(app).fetch('/orders', {
      method: 'POST',
      headers: { cookie: await cookieOf('ada') },
    });
    expect(response.status).toBe(200);
    expect((await testClient(app).fetch('/orders')).status).toBe(401);
  });

  it('refuses keys that are wrong, expired or revoked', async () => {
    const made = await inApp((keys) =>
      keys.create('ada', {
        name: 'Short',
        scopes: ['orders:read'],
        expiresAt: new Date(Date.now() + DAY),
      }),
    );
    expect((await call(`${made.key.slice(0, -1)}!`)).body).toMatchObject({
      status: 401,
      code: 'invalid_api_key',
    });
    expect((await call('nonsense')).status).toBe(401);
    expect((await call(made.key)).status).toBe(200);
    vi.setSystemTime(Date.now() + DAY);
    expect((await call(made.key)).status).toBe(401);

    const other = await inApp((keys) =>
      keys.create('ada', { name: 'Other', scopes: ['orders:read'] }),
    );
    await expect(
      inApp((keys) => keys.revoke('grace', other.id)),
    ).rejects.toMatchObject({ status: 404 });
    expect((await call(other.key)).status).toBe(200);
    await inApp((keys) => keys.revoke('ada', other.id));
    expect((await call(other.key)).status).toBe(401);
    expect(events.map(({ action }) => action)).toEqual([
      'api-key.created',
      'api-key.created',
      'api-key.revoked',
    ]);
    expect(JSON.stringify(events)).not.toContain(other.key);
  });

  it('notes when a key was used, once a minute', async () => {
    const { key } = await inApp((keys) =>
      keys.create('ada', { name: 'Reports', scopes: ['orders:read'] }),
    );
    const lastUsed = async (): Promise<number | undefined> => {
      const [stored] = await inApp((keys) => keys.list('ada'));
      return stored.lastUsedAt?.getTime();
    };
    expect(await lastUsed()).toBeUndefined();
    await call(key);
    const first = await lastUsed();
    expect(first).toBe(Date.now());
    vi.setSystemTime(Date.now() + 59_000);
    await call(key);
    expect(await lastUsed()).toBe(first);
    vi.setSystemTime(Date.now() + 1000);
    await call(key);
    expect(await lastUsed()).toBe(Date.now());
  });

  it('checks the expiry, the scopes and how many there are', async () => {
    const create = async (expiresAt?: Date): Promise<Date | null> =>
      inApp(
        async (keys) =>
          (await keys.create('ada', { name: 'Key', expiresAt })).expiresAt,
      );
    const invalid = { status: 400, code: 'invalid_expiry' };
    await expect(create(new Date())).rejects.toMatchObject(invalid);
    await expect(create(new Date(Number.NaN))).rejects.toMatchObject(invalid);
    await expect(create(new Date(Date.now() + 91 * DAY))).rejects.toMatchObject(
      invalid,
    );
    await expect(
      inApp((keys) =>
        keys.create('ada', { name: 'Key', scopes: ['all' as 'orders:read'] }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'unknown_scope' });

    expect(await create()).toEqual(new Date(Date.now() + 90 * DAY));
    await create();
    await create();
    await expect(create()).rejects.toMatchObject({
      status: 409,
      code: 'too_many_api_keys',
    });
    expect(await inApp((keys) => keys.revokeAll('ada'))).toBe(3);
    expect(await create()).toBeInstanceOf(Date);
  });

  it('refuses a prefix that is not letters and digits', () => {
    expect(() =>
      defineApiKeys({
        database: () => app.injector.get(Database),
        prefix: 'my_app',
        owner: () => ({}),
      }),
    ).toThrow('takes a prefix of 1 to 32 letters and digits, not "my_app"');
  });
});

type KeyClient = ReturnType<typeof createClient<typeof keyRoutes>>;

describe('apiKeyRoutes()', () => {
  it('lets users make, list and revoke their own keys', async () => {
    const clientWith = (cookie: string): KeyClient =>
      createClient<typeof keyRoutes>('http://localhost', {
        fetch: testFetch(app),
        headers: { cookie },
      });
    const ada = clientWith(await cookieOf('ada'));
    const grace = clientWith(await cookieOf('grace'));

    const { key, ...made } = await ada.post('/api-keys', {
      body: { name: ' Reports ', scopes: ['orders:read'] },
    });
    expect((await call(key)).status).toBe(200);
    expect(made).toMatchObject({ name: 'Reports', hint: key.slice(-4) });
    const [listed] = await ada.get('/api-keys');
    expect(listed).toEqual({
      ...made,
      lastUsedAt: expect.any(String) as string,
    });

    expect(await grace.get('/api-keys')).toEqual([]);
    const params = { id: made.id };
    await expect(
      grace.delete('/api-keys/:id', { params }),
    ).rejects.toMatchObject({ status: 404 });
    await ada.delete('/api-keys/:id', { params });
    expect((await call(key)).status).toBe(401);
  });
});
