import { inject } from '@tessellation/core';
import {
  badRequest,
  conflict,
  hashPassword,
  needsRehash,
  SESSION_STORE,
  unauthorized,
  verifyPassword,
} from '@tessellation/http';

import { AccountContext } from './account-context.js';
import type { Account, SignUpFields, User, UserTable } from './columns.js';
import { invalidLink } from './errors.js';
import type { Token } from './links.js';
import type { AccountOptions } from './options.js';
import { normalized } from './store.js';
import { TwoFactor } from './two-factor.js';

/** What a sign-in led to: a user, or a challenge to answer with a two-factor code. */
export type SignInResult<U> =
  | { readonly status: 'signed_in'; readonly user: U }
  | { readonly status: 'code_needed'; readonly challenge: string };

/**
 * Signs users up and in, and keeps their addresses, passwords and
 * two-factor codes. `accountRoutes()` offers it over HTTP, and starts the
 * sessions. What goes wrong throws an `HttpError` with a `code`.
 */
export class Accounts<
  T extends UserTable = UserTable,
> implements AsyncDisposable {
  readonly twoFactor: TwoFactor<T>;
  private readonly context: AccountContext<T>;
  private readonly sessions = inject(SESSION_STORE);

  constructor(options: AccountOptions<T>) {
    this.context = new AccountContext(options);
    this.twoFactor = new TwoFactor(this.context);
  }

  /** The user with this address, however it is capitalised. */
  async byEmail(email: string): Promise<User<T> | undefined> {
    const account = await this.context.store.byEmail(email);
    return account === undefined ? undefined : this.context.shown(account);
  }

  /**
   * Mails a link that makes the account, so that nobody can sign up with an
   * address that isn't theirs. An address that has an account gets another
   * mail, and the caller can't tell. Leave the password out for a user who
   * signs in with links.
   */
  async signUp(
    fields: SignUpFields<T> & {
      readonly email: string;
      readonly password?: string | undefined;
    },
  ): Promise<void> {
    const { password, ...values } = fields;
    const email = normalized(fields.email);
    const passwordHash =
      password === undefined ? null : await hashPassword(password);
    const existing = await this.context.store.byEmail(email);
    await (existing === undefined
      ? this.context.mailSignUp(email, { ...values, email, passwordHash })
      : this.context.mailExisting(existing));
  }

  /** Makes the account that a link from `signUp()` is for. */
  async confirmSignUp(token: string): Promise<User<T>> {
    const values = await this.context.tokens.signUp.read(token);
    if (values === undefined) {
      throw invalidLink();
    }
    const account = await this.context.store.add({
      ...values,
      signedInAt: new Date(),
    });
    if (account === undefined) {
      throw conflict('This account was made before. Sign in to it.', {
        code: 'account_exists',
      });
    }
    return this.context.shown(account);
  }

  /** Checks an address and a password. */
  async signIn(credentials: {
    readonly email: string;
    readonly password: string;
  }): Promise<SignInResult<User<T>>> {
    const { email, password } = credentials;
    await this.context.attempts.check('password', normalized(email));
    const account = await this.context.store.byEmail(email);
    const hash = account?.passwordHash ?? undefined;
    const right = await verifyPassword(password, hash);
    if (account === undefined || hash === undefined || !right) {
      throw unauthorized('The email or password is wrong.', {
        code: 'wrong_credentials',
      });
    }
    if (!needsRehash(hash)) {
      return this.admit(account);
    }
    const passwordHash = await hashPassword(password);
    return this.admit(
      await this.context.store.set(account.id, { passwordHash }),
    );
  }

  /** Finishes a sign-in that needed a code, with one of the authenticator app or a recovery code. */
  async answerChallenge(challenge: string, code: string): Promise<User<T>> {
    const { id } = await this.accountOf(
      this.context.tokens.challenge,
      challenge,
    );
    return this.twoFactor.check(id, code);
  }

  /** Mails a link that signs in, if the address has an account. */
  async requestSignInLink(email: string): Promise<void> {
    const account = await this.context.store.byEmail(email);
    await (account === undefined
      ? this.context.mailNobody(email)
      : this.context.mailSignIn(account));
  }

  /** Signs in the user that a link from `requestSignInLink()` is for. */
  async signInWithLink(token: string): Promise<SignInResult<User<T>>> {
    return this.admit(await this.accountOf(this.context.tokens.signIn, token), [
      'signedInAt',
    ]);
  }

  /** Mails a link to set a new password, if the address has an account. */
  async requestPasswordReset(email: string): Promise<void> {
    const account = await this.context.store.byEmail(email);
    await (account === undefined
      ? this.context.mailNobody(email)
      : this.context.mailPasswordReset(account));
  }

  /** Sets the password with a link from `requestPasswordReset()`, and ends every session. */
  async resetPassword(
    token: string,
    password: string,
  ): Promise<SignInResult<User<T>>> {
    const account = await this.accountOf(
      this.context.tokens.resetPassword,
      token,
    );
    return this.admit(await this.withPassword(account, password));
  }

  /**
   * Changes a user's password and ends every session, the current one too:
   * start a new one. A user without a password sets one with
   * `requestPasswordReset()`.
   */
  async changePassword(
    id: string,
    passwords: { readonly current: string; readonly next: string },
  ): Promise<User<T>> {
    const account = await this.context.store.existing(id);
    await this.checkPassword(account, passwords.current);
    return this.context.shown(await this.withPassword(account, passwords.next));
  }

  /** Mails a link to the new address that changes to it. Users who have a password must give it. */
  async requestEmailChange(
    id: string,
    change: { readonly email: string; readonly password?: string | undefined },
  ): Promise<void> {
    const { store } = this.context;
    const account = await store.existing(id);
    if (account.passwordHash !== null) {
      await this.checkPassword(account, change.password ?? '');
    }
    const email = normalized(change.email);
    const existing = await store.byEmail(email);
    await (existing === undefined
      ? this.context.mailEmailChange(account, email)
      : this.context.mailExisting(existing));
  }

  /** Changes to the address that a link from `requestEmailChange()` is for. */
  async confirmEmailChange(token: string): Promise<User<T>> {
    const { tokens, store } = this.context;
    const data = await tokens.changeEmail.read(token);
    if (data === undefined) {
      throw invalidLink();
    }
    const { id, email } = data;
    if ((await store.byEmail(email)) !== undefined) {
      throw conflict('Another account uses this address.', {
        code: 'email_taken',
      });
    }
    const account = await store.existing(id);
    const changed = await store.set(id, { email });
    this.context.notify('emailChanged', changed, account.email);
    return this.context.shown(changed);
  }

  /** Waits for the mails that are being sent. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.context[Symbol.asyncDispose]();
  }

  private async admit(
    account: Account,
    unlessChanged: readonly 'signedInAt'[] = [],
  ): Promise<SignInResult<User<T>>> {
    const { store, tokens } = this.context;
    if (account.totpSecret !== null) {
      const challenge = await tokens.challenge.create({ id: account.id });
      return { status: 'code_needed', challenge };
    }
    const values = { signedInAt: new Date() };
    const signedIn = await store.change(account, values, unlessChanged);
    if (signedIn === undefined) {
      throw invalidLink();
    }
    return { status: 'signed_in', user: this.context.shown(signedIn) };
  }

  private async checkPassword(
    { email, passwordHash }: Account,
    password: string,
  ): Promise<void> {
    await this.context.attempts.check('password', email);
    if (!(await verifyPassword(password, passwordHash ?? undefined))) {
      throw badRequest('The password is wrong.', { code: 'wrong_password' });
    }
  }

  private async withPassword(
    account: Account,
    password: string,
  ): Promise<Account> {
    const changed = await this.context.store.change(
      account,
      { passwordHash: await hashPassword(password) },
      ['passwordHash'],
    );
    if (changed === undefined) {
      throw invalidLink();
    }
    await this.sessions.deleteFor(account.id);
    this.context.notify('passwordChanged', changed);
    return changed;
  }

  private async accountOf(
    kind: Token<{ readonly id: string }>,
    token: string,
  ): Promise<Account> {
    const data = await kind.read(token);
    if (data === undefined) {
      throw invalidLink();
    }
    return this.context.store.existing(data.id);
  }
}
