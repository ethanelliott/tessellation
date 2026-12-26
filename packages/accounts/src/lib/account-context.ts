import { inject, settings } from '@tessellation/core';
import { Mailer, type MailMessage } from '@tessellation/mail';
import { tableName } from '@tessellation/orm/dialect';

import { Attempts } from './attempts.js';
import type { Account, User, UserTable } from './columns.js';
import { accountTokens, type AccountTokens, pageUrl } from './links.js';
import { type AccountMails, defaultMails, type MailContent } from './mails.js';
import type { AccountOptions, AccountPages } from './options.js';
import { Outbox } from './outbox.js';
import { AccountStore, normalized } from './store.js';

type Notice =
  'emailChanged' | 'passwordChanged' | 'twoFactorOff' | 'twoFactorOn';

const SECRETS = new Set([
  'passwordHash',
  'totpSecret',
  'totpStep',
  'recoveryCodes',
]);

export class AccountContext<T extends UserTable> implements AsyncDisposable {
  readonly name: string;
  readonly store: AccountStore;
  readonly attempts: Attempts;
  readonly tokens: AccountTokens;
  private readonly outbox: Outbox;
  private readonly mails: AccountMails<User<T>>;
  private readonly pages: AccountPages | undefined;

  constructor(options: AccountOptions<T>) {
    const { users, name, pages, attempts, links } = options;
    const scope = tableName(users);
    const { limit, window } = attempts ?? { limit: 10, window: '15m' };
    this.name = name;
    this.pages = pages;
    this.store = new AccountStore(users, options.database);
    this.attempts = new Attempts(
      `accounts ${scope}`,
      limit,
      settings.toMilliseconds(window, 'defineAccounts() attempts.window'),
    );
    this.tokens = accountTokens(this.store, {
      scope,
      links: links?.expireIn ?? '1h',
      signInLinks: links?.signInExpireIn ?? '15m',
    });
    this.outbox = new Outbox(options.deliver ?? byMailer());
    this.mails = { ...defaultMails, ...options.mails };
  }

  shown(account: Account): User<T> {
    const user: Partial<Account> = Object.fromEntries(
      Object.entries(account).filter(([key]) => !SECRETS.has(key)),
    );
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a row of the given table has its other columns too.
    return user as User<T>;
  }

  async mailSignUp(email: string, values: Partial<Account>): Promise<void> {
    await this.mailLink(email, async () => {
      const token = await this.tokens.signUp.create(values);
      return this.mails.signUp({
        application: this.name,
        url: pageUrl(this.pages, 'signUp', token),
      });
    });
  }

  async mailExisting(account: Account): Promise<void> {
    await this.mailTo(account, 'accountExists');
  }

  async mailPasswordReset(account: Account): Promise<void> {
    await this.mailTo(account, 'resetPassword');
  }

  async mailSignIn(account: Account): Promise<void> {
    await this.mailLink(account.email, async () => {
      const token = await this.tokens.signIn.create({ id: account.id });
      return this.mails.signIn({
        ...this.about(account),
        url: pageUrl(this.pages, 'signIn', token),
      });
    });
  }

  async mailNobody(email: string): Promise<void> {
    await this.attempts.allows('mail', normalized(email));
  }

  async mailEmailChange(account: Account, email: string): Promise<void> {
    await this.mailLink(email, async () => {
      const token = await this.tokens.changeEmail.create({
        id: account.id,
        email,
      });
      return this.mails.changeEmail({
        ...this.about(account),
        url: pageUrl(this.pages, 'changeEmail', token),
      });
    });
  }

  notify(kind: Notice, account: Account, to = account.email): void {
    this.outbox.add(() => ({ to, ...this.mails[kind](this.about(account)) }));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.outbox[Symbol.asyncDispose]();
  }

  private async mailTo(
    account: Account,
    kind: 'accountExists' | 'resetPassword',
  ): Promise<void> {
    await this.mailLink(account.email, async () => {
      const token = await this.tokens.resetPassword.create({ id: account.id });
      return this.mails[kind]({
        ...this.about(account),
        url: pageUrl(this.pages, 'resetPassword', token),
      });
    });
  }

  private async mailLink(
    to: string,
    compose: () => Promise<MailContent>,
  ): Promise<void> {
    if (await this.attempts.allows('mail', to)) {
      this.outbox.add(async () => ({ to, ...(await compose()) }));
    } else {
      this.outbox.dropped();
    }
  }

  private about(account: Account): {
    readonly application: string;
    readonly user: User<T>;
  } {
    return { application: this.name, user: this.shown(account) };
  }
}

function byMailer(): (message: MailMessage) => Promise<unknown> {
  const mailer = inject(Mailer);
  return async (message) => mailer.send(message);
}
