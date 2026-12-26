import { randomUUID } from 'node:crypto';

import {
  type Application,
  provideEncryption,
  runInInjectionContext,
} from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import {
  authenticated,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  RATE_LIMIT_STORE,
  routes,
  sessionAuth,
} from '@tessellation/http';
import { createClient } from '@tessellation/http/client';
import { testClient, testFetch, totpCode } from '@tessellation/http/testing';
import { provideMail, provideTestMail, TestMailbox } from '@tessellation/mail';
import { table, text, timestamp, uuid } from '@tessellation/orm';
import { Database, provideDatabase, sql } from '@tessellation/sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { accountColumns, accountRoutes, defineAccounts } from '../index.js';

const users = table('users', {
  id: uuid().primaryKey().defaultFn(randomUUID),
  ...accountColumns(),
  name: text(),
  birthday: timestamp().nullable(),
});

const Members = defineAccounts({
  users,
  database: () => app.injector.get(Database),
  name: 'Harbour',
  signUp: z.object({ name: z.string().min(1), birthday: z.coerce.date() }),
  pages: { resetPassword: 'https://app.example.com/reset?from=mail' },
  mails: {
    signIn: ({ url, user }) => ({
      subject: `Hello ${user.name}`,
      text: `Open ${url}`,
    }),
  },
});

const ADA = {
  email: 'Ada@Example.com',
  password: 'correct horse',
  name: 'Ada',
  birthday: '1815-12-10',
};

const memberRoutes = accountRoutes(Members, {
  principal: ({ name }) => ({ roles: [name.toLowerCase()] }),
  limit: { limit: 1000, window: '1m' },
});

let app: Application & AsyncDisposable;
let mailbox: TestMailbox;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mailbox = new TestMailbox();
  app = await createTestApplication({
    config: {
      sqlite: { path: ':memory:' },
      http: { publicUrl: 'https://harbour.example.com' },
      mail: { from: 'hello@harbour.example.com' },
    },
    providers: [
      provideDatabase(),
      provideEncryption(),
      provideMail(),
      provideTestMail(mailbox),
      provideHttp(),
      provideAuth(sessionAuth()),
      provideRoutes(
        memberRoutes,
        routes('/me', { middleware: [authenticated()] }, (r) => [
          r.get('/', { handler: () => principal().roles }),
        ]),
      ),
    ],
  });
  await app.injector.get(Database).query(sql`create table users (
    id text primary key,
    email text not null unique,
    password_hash text,
    signed_in_at text,
    totp_secret text,
    totp_step integer,
    recovery_codes text,
    name text not null,
    birthday text
  )`);
});

afterEach(async () => {
  await app.stop();
  vi.useRealTimers();
});

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

class Browser {
  private cookie = '';

  async post(path: string, body?: unknown, method = 'POST'): Promise<Answer> {
    const response = await testClient(app).fetch(path, {
      method,
      headers: { cookie: this.cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const cookie = response.headers.getSetCookie().at(0);
    this.cookie = cookie?.split(';', 1).at(0) ?? this.cookie;
    const text = await response.text();
    return {
      status: response.status,
      body: (text === '' ? {} : JSON.parse(text)) as Answer['body'],
    };
  }

  async roles(): Promise<unknown> {
    const { status, body } = await this.post('/me', undefined, 'GET');
    return status === 200 ? body : status;
  }
}

async function mailTo(address: string, subject: string): Promise<string> {
  return vi.waitFor(() => {
    const mail = mailbox
      .to(address)
      .findLast((message) => message.subject.includes(subject));
    expect(mail).toBeDefined();
    return mail?.text ?? '';
  });
}

async function tokenIn(address: string, subject: string): Promise<string> {
  const text = await mailTo(address, subject);
  const url = new URL(/https:\S+/.exec(text)?.[0] ?? '');
  return url.searchParams.get('token') ?? '';
}

async function signedUp(): Promise<Browser> {
  const browser = new Browser();
  await browser.post('/account/sign-up', ADA);
  const token = await tokenIn('ada@example.com', 'Welcome');
  const { body } = await browser.post('/account/sign-up/confirm', { token });
  expect(body).toEqual({ status: 'signed_in' });
  return browser;
}

const signInWith = (password: string): Record<string, string> => ({
  email: 'ADA@example.com ',
  password,
});

describe('signing up', () => {
  it('makes the account once the address is confirmed, and signs in', async () => {
    const browser = await signedUp();
    expect(await browser.roles()).toEqual(['ada']);

    const ada = await app.injector.get(Members).byEmail('ada@example.com');
    expect(ada).toEqual({
      id: expect.any(String) as string,
      email: 'ada@example.com',
      signedInAt: expect.any(Date) as Date,
      name: 'Ada',
      birthday: new Date('1815-12-10'),
    });
    await browser.post('/account/sign-out');
    expect(await browser.roles()).toBe(401);
  });

  it('answers the same for an address with an account, and mails its user', async () => {
    await signedUp();
    const again = await new Browser().post('/account/sign-up', {
      ...ADA,
      password: 'another password',
    });
    expect(again).toEqual({ status: 202, body: {} });
    const text = await mailTo('ada@example.com', 'already have');
    expect(text).toContain('https://app.example.com/reset?from=mail&token=');
  });

  it('makes one account of a link', async () => {
    const browser = new Browser();
    await browser.post('/account/sign-up', ADA);
    const token = await tokenIn('ada@example.com', 'Welcome');
    const confirm = async (): Promise<Answer> =>
      new Browser().post('/account/sign-up/confirm', { token });
    expect((await confirm()).status).toBe(200);
    expect(await confirm()).toMatchObject({
      status: 409,
      body: { code: 'account_exists' },
    });
    vi.setSystemTime(Date.now() + 3_600_001);
    expect(await confirm()).toMatchObject({
      status: 400,
      body: { code: 'invalid_link' },
    });
  });

  it('checks the password and the other fields', async () => {
    const { status } = await new Browser().post('/account/sign-up', {
      ...ADA,
      password: 'short',
      name: '',
    });
    expect(status).toBe(400);
  });
});

describe('signing in', () => {
  it('refuses a wrong password as it does an unknown address', async () => {
    await signedUp();
    const browser = new Browser();
    const wrong = await browser.post('/account/sign-in', signInWith('wrong'));
    const unknown = await browser.post('/account/sign-in', {
      email: 'eve@example.com',
      password: 'wrong',
    });
    expect(wrong.status).toBe(401);
    expect(unknown.body['code']).toBe('wrong_credentials');
    expect(unknown.body['detail']).toBe(wrong.body['detail']);

    const right = await browser.post(
      '/account/sign-in',
      signInWith(ADA.password),
    );
    expect(right.body).toEqual({ status: 'signed_in' });
    expect(await browser.roles()).toEqual(['ada']);
  });

  it('stops guesses at one account, whoever makes them', async () => {
    await signedUp();
    for (let tries = 0; tries < 10; tries += 1) {
      await new Browser().post('/account/sign-in', signInWith('guess'));
    }
    expect(
      await new Browser().post('/account/sign-in', signInWith(ADA.password)),
    ).toMatchObject({ status: 429, body: { code: 'too_many_attempts' } });
  });

  it('works with a link, once', async () => {
    await signedUp();
    vi.setSystemTime(Date.now() + 1000);
    const browser = new Browser();
    const { status } = await browser.post('/account/sign-in/link', {
      email: ADA.email,
    });
    expect(status).toBe(202);
    const token = await tokenIn('ada@example.com', 'Hello Ada');
    const open = async (): Promise<Answer> =>
      browser.post('/account/sign-in/link/confirm', { token });
    const both = await Promise.all([open(), open()]);
    expect(both.map((answer) => answer.status).toSorted()).toEqual([200, 400]);
    expect((await open()).status).toBe(400);
  });

  it('mails nobody without an account, and one address only so often', async () => {
    await signedUp();
    const browser = new Browser();
    const ask = async (email: string): Promise<Answer> =>
      browser.post('/account/sign-in/link', { email });
    expect(await ask('eve@example.com')).toEqual({ status: 202, body: {} });
    for (let mails = 0; mails < 15; mails += 1) {
      expect((await ask(ADA.email)).status).toBe(202);
    }
    await app.stop();
    expect(mailbox.to('eve@example.com')).toHaveLength(0);
    expect(mailbox.to('ada@example.com')).toHaveLength(10);
  });

  it('does the same work before it answers, whether or not there is an account', async () => {
    await signedUp();
    const members = app.injector.get(Members);
    const reads = vi.spyOn(app.injector.get(Database), 'from');
    const counts = vi.spyOn(app.injector.get(RATE_LIMIT_STORE), 'hit');
    const work = async (ask: () => Promise<void>): Promise<number[]> => {
      reads.mockClear();
      counts.mockClear();
      await ask();
      return [reads.mock.calls.length, counts.mock.calls.length];
    };
    for (const email of [ADA.email, 'eve@example.com']) {
      expect(await work(() => members.requestPasswordReset(email))).toEqual([
        1, 1,
      ]);
      expect(await work(() => members.requestSignInLink(email))).toEqual([
        1, 1,
      ]);
    }
  });
});

describe('passwords', () => {
  it('are reset with a link, which ends every session', async () => {
    const old = await signedUp();
    const browser = new Browser();
    await browser.post('/account/password/reset', { email: ADA.email });
    const token = await tokenIn('ada@example.com', 'Set a new');
    const reset = async (password: string): Promise<Answer> =>
      browser.post('/account/password/reset/confirm', { token, password });

    expect((await reset('a new password')).body).toEqual({
      status: 'signed_in',
    });
    expect(await browser.roles()).toEqual(['ada']);
    expect(await old.roles()).toBe(401);
    expect((await reset('once more, please')).status).toBe(400);
    await mailTo('ada@example.com', 'password was changed');
    expect(
      (await browser.post('/account/sign-in', signInWith(ADA.password))).status,
    ).toBe(401);
  });

  it('are changed by who knows the current one', async () => {
    const browser = await signedUp();
    const other = new Browser();
    await other.post('/account/sign-in', signInWith(ADA.password));
    const change = async (current: string): Promise<Answer> =>
      browser.post(
        '/account/password',
        { current, next: 'a new password' },
        'PUT',
      );

    expect((await change('wrong')).body['code']).toBe('wrong_password');
    expect((await change(ADA.password)).status).toBe(204);
    expect(await browser.roles()).toEqual(['ada']);
    expect(await other.roles()).toBe(401);
  });
});

describe('addresses', () => {
  it('change once the new one is confirmed', async () => {
    const browser = await signedUp();
    const ask = async (password?: string): Promise<Answer> =>
      browser.post('/account/email', { email: 'ada@new.example', password });

    expect((await ask()).status).toBe(400);
    expect((await ask(ADA.password)).status).toBe(202);
    const token = await tokenIn('ada@new.example', 'Confirm');
    expect(
      (await new Browser().post('/account/email/confirm', { token })).status,
    ).toBe(204);
    await mailTo('ada@example.com', 'address was changed');
    const accounts = app.injector.get(Members);
    expect(await accounts.byEmail('ada@example.com')).toBeUndefined();
    expect(await accounts.byEmail('ada@new.example')).toBeDefined();
    expect(
      (await browser.post('/account/email/confirm', { token })).status,
    ).toBe(400);
  });
});

describe('two-factor codes', () => {
  async function withCodes(): Promise<{
    readonly browser: Browser;
    readonly secret: string;
    readonly recoveryCodes: readonly string[];
  }> {
    const browser = await signedUp();
    const { body } = await browser.post('/account/two-factor');
    const { secret, setup, uri } = z
      .object({ secret: z.string(), setup: z.string(), uri: z.string() })
      .parse(body);
    expect(uri).toContain('otpauth://totp/Harbour');
    const enabled = await browser.post('/account/two-factor/confirm', {
      setup,
      code: totpCode(secret),
    });
    vi.setSystemTime(Date.now() + 30_000);
    return {
      browser,
      secret,
      recoveryCodes: z.array(z.string()).parse(enabled.body['recoveryCodes']),
    };
  }

  async function challenged(browser: Browser): Promise<unknown> {
    const { body } = await browser.post(
      '/account/sign-in',
      signInWith(ADA.password),
    );
    expect(body['status']).toBe('code_needed');
    expect(await browser.roles()).toBe(401);
    return body['challenge'];
  }

  it('are asked for after the password, and work once', async () => {
    const { secret } = await withCodes();
    const browser = new Browser();
    const challenge = await challenged(browser);
    const answer = async (code: string): Promise<Answer> =>
      browser.post('/account/sign-in/code', { challenge, code });

    expect((await answer('000000')).body['code']).toBe('wrong_code');
    const code = totpCode(secret);
    expect((await answer(code)).status).toBe(200);
    expect(await browser.roles()).toEqual(['ada']);

    const next = await challenged(new Browser());
    expect(
      (await browser.post('/account/sign-in/code', { challenge: next, code }))
        .status,
    ).toBe(400);
  });

  it('can be a recovery code, once', async () => {
    const { recoveryCodes } = await withCodes();
    const signIn = async (): Promise<number> => {
      const browser = new Browser();
      const challenge = await challenged(browser);
      const code = recoveryCodes.at(3);
      return (await browser.post('/account/sign-in/code', { challenge, code }))
        .status;
    };
    expect(recoveryCodes).toHaveLength(10);
    expect(await signIn()).toBe(200);
    expect(await signIn()).toBe(400);
  });

  it('are asked for after a link and a new password too', async () => {
    await withCodes();
    const browser = new Browser();
    await browser.post('/account/sign-in/link', { email: ADA.email });
    const token = await tokenIn('ada@example.com', 'Hello Ada');
    expect(
      (await browser.post('/account/sign-in/link/confirm', { token })).body,
    ).toMatchObject({ status: 'code_needed' });
    await browser.post('/account/password/reset', { email: ADA.email });
    expect(
      (
        await browser.post('/account/password/reset/confirm', {
          token: await tokenIn('ada@example.com', 'Set a new'),
          password: 'a new password',
        })
      ).body,
    ).toMatchObject({ status: 'code_needed' });
  });

  it('are turned off, and their recovery codes replaced, with a code', async () => {
    const { browser, secret, recoveryCodes } = await withCodes();
    expect((await browser.post('/account/two-factor')).status).toBe(409);
    const replaced = await browser.post('/account/two-factor/recovery-codes', {
      code: totpCode(secret),
    });
    expect(replaced.body['recoveryCodes']).toHaveLength(10);
    const off = async (code: unknown): Promise<number> =>
      (await browser.post('/account/two-factor/off', { code })).status;
    expect(await off(recoveryCodes[0])).toBe(400);
    expect(
      await off(z.array(z.string()).parse(replaced.body['recoveryCodes'])[0]),
    ).toBe(204);
    expect(
      (await new Browser().post('/account/sign-in', signInWith(ADA.password)))
        .body,
    ).toEqual({ status: 'signed_in' });
  });
});

describe('accountRoutes()', () => {
  it('has types for createClient()', async () => {
    const api = createClient<typeof memberRoutes>('http://test', {
      fetch: testFetch(app),
    });
    const body = { ...ADA, birthday: ADA.birthday };
    await api.post('/account/sign-up', { body });
    const token = await tokenIn('ada@example.com', 'Welcome');
    const { status } = await api.post('/account/sign-up/confirm', {
      body: { token },
    });
    expect(status).toBe('signed_in');
  });
});

describe('defineAccounts()', () => {
  it('serves accounts without passwords, tokens of which work for no other', async () => {
    const guests = table('guests', {
      id: uuid().primaryKey().defaultFn(randomUUID),
      ...accountColumns(),
    });
    const sent: string[] = [];
    const Guests = defineAccounts({
      users: guests,
      database: () => app.injector.get(Database),
      name: 'Harbour',
      deliver: ({ text: body }) => Promise.resolve(sent.push(body)),
    });
    const db = app.injector.get(Database);
    await db.query(
      sql`create table guests (id text primary key, email text not null unique, password_hash text, signed_in_at text, totp_secret text, totp_step integer, recovery_codes text)`,
    );
    await runInInjectionContext(app.injector, async () => {
      const accounts = app.injector.get(Guests);
      await accounts.signUp({ email: 'bob@example.com' });
      await vi.waitFor(() => {
        expect(sent).toHaveLength(1);
      });
      const token = /token=(\S+)/.exec(sent[0] ?? '')?.[1] ?? '';
      await expect(
        app.injector.get(Members).confirmSignUp(token),
      ).rejects.toMatchObject({ code: 'invalid_link' });
      const bob = await accounts.confirmSignUp(token);
      expect(bob.email).toBe('bob@example.com');
      await expect(
        accounts.signIn({ email: 'bob@example.com', password: '' }),
      ).rejects.toMatchObject({ code: 'wrong_credentials' });
    });
  });
});
