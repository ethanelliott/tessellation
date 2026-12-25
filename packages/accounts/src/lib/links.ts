import { deserialize, serialize } from 'node:v8';

import { defineToken, type settings } from '@tessellation/core';
import { publicUrl } from '@tessellation/http';

import type { Account } from './columns.js';
import type { AccountPages } from './options.js';
import type { AccountStore } from './store.js';

interface OfAccount {
  readonly id: string;
}

export interface AccountTokens {
  readonly signUp: Token<Partial<Account>>;
  readonly signIn: Token<OfAccount>;
  readonly resetPassword: Token<OfAccount>;
  readonly changeEmail: Token<OfAccount & { readonly email: string }>;
  readonly challenge: Token<OfAccount>;
  readonly twoFactor: Token<OfAccount & { readonly secret: string }>;
}

export interface Token<T> {
  readonly create: (data: T) => Promise<string>;
  readonly read: (token: string) => Promise<T | undefined>;
}

export interface TokenSettings {
  /** Tells the tokens of several kinds of account in one application apart. */
  readonly scope: string;
  readonly links: settings.Duration;
  readonly signInLinks: settings.Duration;
}

const SHORT = '15m';

const PAGES: Required<AccountPages> = {
  signUp: '/sign-up/confirm',
  signIn: '/sign-in/link',
  resetPassword: '/password/reset',
  changeEmail: '/email/confirm',
};

export function accountTokens(
  store: AccountStore,
  { scope, links, signInLinks }: TokenSettings,
): AccountTokens {
  const kind = <T extends OfAccount>(
    name: string,
    expiresIn: settings.Duration,
    state: (account: Account) => unknown[] = () => [],
  ): Token<T> =>
    defineToken<T>(`accounts ${scope} ${name}`, {
      expiresIn,
      boundTo: async ({ id }) => {
        const account = await store.byId(id);
        return account === undefined
          ? undefined
          : JSON.stringify([
              account.email,
              account.passwordHash,
              ...state(account),
            ]);
      },
    });
  return {
    signUp: serialized(
      defineToken<string>(`accounts ${scope} sign up`, { expiresIn: links }),
    ),
    signIn: kind('sign in', signInLinks, ({ signedInAt }) => [signedInAt]),
    resetPassword: kind('reset password', links),
    changeEmail: kind('change email', links),
    challenge: kind('challenge', SHORT, ({ totpStep }) => [totpStep]),
    twoFactor: kind('two-factor', SHORT, ({ totpSecret }) => [totpSecret]),
  };
}

function serialized(token: Token<string>): Token<Partial<Account>> {
  return {
    create: async (data) => token.create(serialize(data).toString('base64')),
    read: async (text) => {
      const data = await token.read(text);
      return data === undefined
        ? undefined
        : // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only create() can have made the token.
          (deserialize(Buffer.from(data, 'base64')) as Partial<Account>);
    },
  };
}

export function pageUrl(
  pages: AccountPages | undefined,
  page: keyof AccountPages,
  token: string,
): string {
  const path = pages?.[page] ?? PAGES[page];
  const url = new URL(path.startsWith('/') ? publicUrl(path) : path);
  url.searchParams.set('token', token);
  return url.href;
}
