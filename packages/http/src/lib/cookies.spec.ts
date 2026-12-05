import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  HttpServer,
  noContent,
  ok,
  parseCookies,
  provideHttp,
  reply,
  routes,
  serializeCookie,
} from '../index.js';

const UWS_MODULE = 'uWebSockets.js';
const TRANSPORTS = (await import(UWS_MODULE).then(
  () => true,
  () => false,
))
  ? ['node', 'uws']
  : ['node'];

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

const WEEK = 7 * 24 * 3600 * 1000;

const tree = routes('/', (r) => [
  r.post('/login', {
    handler: () =>
      ok({ ok: true })
        .cookie('sid', 'abc 123;=', { maxAge: WEEK })
        .cookie('theme', 'dark', { httpOnly: false, sameSite: 'strict' }),
  }),
  r.post('/logout', {
    handler: () => noContent().clearCookie('sid'),
  }),
  r.get('/me', {
    handler: ({ request }) => ({
      sid: request.cookie('sid') ?? null,
      all: request.cookies,
    }),
  }),
  r.get('/both', {
    handler: () =>
      reply(200, 'ok', { 'set-cookie': 'legacy=1' }).cookie('modern', '2'),
  }),
]);

describe('serializeCookie', () => {
  it('uses safe defaults and percent-encodes the value', () => {
    expect(serializeCookie('sid', 'a b;c')).toBe(
      'sid=a%20b%3Bc; Path=/; HttpOnly; Secure; SameSite=Lax',
    );
  });

  it('writes every attribute', () => {
    expect(
      serializeCookie('id', '1', {
        maxAge: 90_500,
        expires: new Date('2027-01-01T00:00:00Z'),
        path: '/app',
        domain: 'example.com',
        httpOnly: false,
        sameSite: 'none',
        partitioned: true,
      }),
    ).toBe(
      'id=1; Max-Age=90; Expires=Fri, 01 Jan 2027 00:00:00 GMT; Path=/app; Domain=example.com; Secure; SameSite=None; Partitioned',
    );
  });

  it('refuses names, attributes and combinations browsers would reject', () => {
    expect(() => serializeCookie('bad name', 'x')).toThrow(
      'Invalid cookie name "bad name"',
    );
    expect(() => serializeCookie('a', 'x', { path: '/; Secure=no' })).toThrow(
      'invalid path',
    );
    expect(() =>
      serializeCookie('a', 'x', { sameSite: 'none', secure: false }),
    ).toThrow('SameSite=None');
    expect(() =>
      serializeCookie('a', 'x', { partitioned: true, secure: false }),
    ).toThrow('requires secure: true');
    expect(() => serializeCookie('a', 'x', { maxAge: Infinity })).toThrow(
      'finite maxAge',
    );
  });
});

describe('parseCookies', () => {
  it('parses names and decoded values, keeping the first of repeats', () => {
    expect(
      parseCookies('sid=abc%20123%3B%3D; theme="dark"; sid=shadowed; junk; =x'),
    ).toEqual({ sid: 'abc 123;=', theme: 'dark' });
    expect(parseCookies('bad=%E0%A4%A')).toEqual({ bad: '%E0%A4%A' });
    expect(parseCookies(undefined)).toEqual({});
    // Not inherited from Object.prototype.
    expect(parseCookies('a=1')['toString']).toBeUndefined();
  });
});

describe('in-process requests', () => {
  it('sends each cookie as its own header and reads them back', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ http: { transport: 'none' } }),
        provideHttp({ routes: [tree] }),
      ],
    });
    apps.push(app);
    await app.start();
    const server = app.injector.get(HttpServer);

    const login = await server.request({ method: 'POST', path: '/login' });
    expect(login.cookies).toEqual([
      'sid=abc%20123%3B%3D; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax',
      'theme=dark; Path=/; Secure; SameSite=Strict',
    ]);

    const me = await server.request({
      path: '/me',
      headers: { cookie: 'sid=abc%20123%3B%3D; theme=dark' },
    });
    expect(me.json()).toEqual({
      sid: 'abc 123;=',
      all: { sid: 'abc 123;=', theme: 'dark' },
    });
  });
});

describe.each(TRANSPORTS)('cookies over %s', (transport) => {
  async function start(): Promise<string> {
    const app = createApplication({
      providers: [
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport },
        }),
        provideHttp({ routes: [tree] }),
      ],
    });
    apps.push(app);
    await app.start();
    return `http://127.0.0.1:${app.injector.get(HttpServer).port}`;
  }

  it('sends several Set-Cookie headers', async () => {
    const url = await start();

    const login = await fetch(`${url}/login`, { method: 'POST' });
    expect(login.headers.getSetCookie()).toEqual([
      'sid=abc%20123%3B%3D; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax',
      'theme=dark; Path=/; Secure; SameSite=Strict',
    ]);

    const both = await fetch(`${url}/both`);
    expect(both.headers.getSetCookie()).toEqual([
      'legacy=1',
      'modern=2; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });

  it('clears cookies', async () => {
    const url = await start();

    const logout = await fetch(`${url}/logout`, { method: 'POST' });

    expect(logout.status).toBe(204);
    expect(logout.headers.getSetCookie()).toEqual([
      'sid=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; Secure; SameSite=Lax',
    ]);
  });

  it('reads request cookies', async () => {
    const url = await start();

    const me = await fetch(`${url}/me`, {
      headers: { cookie: 'sid=s%201; other=x' },
    });

    expect((await me.json()) as unknown).toMatchObject({ sid: 's 1' });
  });
});
