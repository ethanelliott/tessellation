import {
  type Application,
  createApplication,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  authenticated,
  HttpServer,
  jwtAuth,
  jwtSigner,
  MemorySessionStore,
  noContent,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  SESSION_STORE,
  sessionAuth,
  type SessionAuthOptions,
  signIn,
  signOut,
  signOutEverywhere,
} from '../../index.js';

const apps: Application[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const secret = 's'.repeat(32);

const tree = routes('/', (r) => [
  r.get('/me', {
    middleware: [authenticated()],
    handler: () => principal(),
  }),
  r.get('/public', { handler: () => 'hello' }),
  r.post('/login', {
    handler: async () => {
      await signIn({ id: 'ada', roles: ['cook'], claims: { plan: 'pro' } });
      return noContent();
    },
  }),
  r.post('/logout', {
    handler: async () => {
      await signOut();
      return noContent();
    },
  }),
  r.post('/password', {
    middleware: [authenticated()],
    handler: async () => {
      await signOutEverywhere(principal().id, { keepCurrent: true });
      return noContent();
    },
  }),
]);

interface Answer {
  readonly status: number;
  readonly body: string;
  readonly cookie: string | undefined;
  readonly headers: Headers;
}

type Send = (
  method: string,
  path: string,
  headers?: Record<string, string>,
) => Promise<Answer>;

async function start(
  options: SessionAuthOptions = {},
  extra: Provider[] = [],
): Promise<{ send: Send; store: MemorySessionStore }> {
  const store = new MemorySessionStore();
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1' },
        logging: { level: 'silent' },
      }),
      provideHttp(),
      provide(SESSION_STORE, { useValue: store }),
      provideAuth(sessionAuth(options), jwtAuth({ secret })),
      provideRoutes(tree),
      ...extra,
    ],
  });
  apps.push(app);
  await app.start();
  const { port } = app.injector.get(HttpServer);
  return {
    store,
    send: async (method, path, headers = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
      });
      return {
        status: response.status,
        body: await response.text(),
        cookie: response.headers.getSetCookie().at(0),
        headers: response.headers,
      };
    },
  };
}

function cookieOf({ cookie }: Answer): { cookie: string } {
  return { cookie: cookie?.split(';')[0] ?? '' };
}

describe('sessionAuth()', () => {
  it('signs in with a cookie, and out again', async () => {
    const { send, store } = await start();
    const login = await send('POST', '/login');

    expect(login.cookie).toMatch(
      /^__Host-session=[\w-]{43}; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(login.headers.get('cache-control')).toBe('no-store');
    const session = cookieOf(login);
    const me = await send('GET', '/me', session);
    expect(JSON.parse(me.body)).toEqual({
      id: 'ada',
      roles: ['cook'],
      claims: { plan: 'pro' },
      strategy: 'session',
    });
    expect(me.cookie).toBeUndefined();
    expect(me.headers.get('cache-control')).toBeNull();

    const logout = await send('POST', '/logout', session);
    expect(logout.cookie).toMatch(/^__Host-session=; Max-Age=0;/);
    expect((await send('GET', '/me', session)).status).toBe(401);
    expect(store.size).toBe(0);
  });

  it('never stores the token itself, and gives a new one at each sign-in', async () => {
    const { send, store } = await start();
    const first = cookieOf(await send('POST', '/login'));
    const token = first.cookie.split('=')[1];
    expect(await store.get(token)).toBeUndefined();

    const second = cookieOf(await send('POST', '/login', first));
    expect(second.cookie).not.toBe(first.cookie);
    expect((await send('GET', '/me', first)).status).toBe(401);
    expect((await send('GET', '/me', second)).status).toBe(200);
    expect(store.size).toBe(1);
  });

  it('ignores a cookie it does not know, leaving other strategies to answer', async () => {
    const { send } = await start();
    const unknown = { cookie: '__Host-session=nope' };

    const anonymous = await send('GET', '/public', unknown);
    expect(anonymous).toMatchObject({ status: 200, cookie: undefined });
    const token = jwtSigner({ secret }).sign({ sub: 'service' });
    const service = await send('GET', '/me', {
      ...unknown,
      authorization: `Bearer ${token}`,
    });
    expect(JSON.parse(service.body)).toMatchObject({
      id: 'service',
      strategy: 'bearer',
    });
  });

  it('extends a session while it is used, up to its longest life', async () => {
    const { send } = await start({ idleTimeout: '1h', maxAge: '100m' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const after = (minutes: number): void => {
      vi.setSystemTime(Date.now() + minutes * 60_000);
    };
    const session = cookieOf(await send('POST', '/login'));

    after(1);
    expect((await send('GET', '/me', session)).cookie).toBeUndefined();
    after(49);
    const renewed = await send('GET', '/me', session);
    expect(renewed.cookie).toContain(session.cookie);
    expect(renewed.cookie).toContain('Max-Age=3000');
    after(45);
    expect((await send('GET', '/me', session)).status).toBe(200);
    after(6);
    expect((await send('GET', '/me', session)).status).toBe(401);

    const idle = cookieOf(await send('POST', '/login'));
    after(61);
    expect((await send('GET', '/me', idle)).status).toBe(401);
  });

  it('refuses writes another origin sends with the cookie', async () => {
    const { send } = await start({
      csrf: { origins: ['https://admin.example.com'] },
    });
    const session = cookieOf(await send('POST', '/login'));
    const from = (origin: string): Record<string, string> => ({
      ...session,
      origin,
      'sec-fetch-site': 'cross-site',
    });

    expect(
      (await send('POST', '/password', from('https://evil.example'))).status,
    ).toBe(403);
    expect(
      (await send('POST', '/password', from('https://admin.example.com')))
        .status,
    ).toBe(204);
    expect(
      (await send('GET', '/me', from('https://evil.example'))).status,
    ).toBe(200);
  });

  it('ends the other sessions of a principal', async () => {
    const { send } = await start();
    const phone = cookieOf(await send('POST', '/login'));
    const laptop = cookieOf(await send('POST', '/login'));

    await send('POST', '/password', laptop);

    expect((await send('GET', '/me', phone)).status).toBe(401);
    expect((await send('GET', '/me', laptop)).status).toBe(200);
  });

  it('reads the principal afresh, and ends the session of one that is gone', async () => {
    let roles: string[] | undefined = ['admin'];
    const { send, store } = await start({
      cookie: { secure: false },
      principal: (stored) =>
        roles === undefined ? undefined : { ...stored, roles },
    });
    const session = cookieOf(await send('POST', '/login'));
    expect(session.cookie).toMatch(/^session=/);

    expect(JSON.parse((await send('GET', '/me', session)).body)).toMatchObject({
      roles: ['admin'],
    });
    roles = undefined;
    const gone = await send('GET', '/public', session);
    expect(gone).toMatchObject({ status: 200 });
    expect(gone.cookie).toMatch(/^session=; Max-Age=0;/);
    expect(store.size).toBe(0);
  });

  it('says how to set it up when used without it', async () => {
    await expect(signIn({ id: 'ada' })).rejects.toThrow(
      'signIn() works in a request, with sessionAuth() in provideAuth().',
    );
  });
});

describe('MemorySessionStore', () => {
  it('ends the least recently renewed sessions past maxSessions', async () => {
    const store = new MemorySessionStore({ maxSessions: 2 });
    const session = {
      principal: { id: 'ada', roles: [], claims: {} },
      createdAt: 0,
      renewedAt: 0,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    await store.create('a', session, 1000);
    await store.create('b', session, 1000);
    await store.renew('a', session, 1000);
    await store.create('c', session, 1000);

    expect(await store.get('b')).toBeUndefined();
    expect(await store.get('a')).toBeDefined();
    expect(await store.renew('b', session, 1000)).toBe(false);
    expect(store.size).toBe(2);
  });
});
