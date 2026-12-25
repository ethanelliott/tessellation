import type { settings } from '@tessellation/core';
import type { MailMessage } from '@tessellation/mail';
import type { AnyTable } from '@tessellation/orm';
import type { z } from 'zod';

import type { SignUpFields, User, UserTable } from './columns.js';
import type { AccountMails } from './mails.js';
import type { AccountDatabase } from './store.js';

/**
 * The pages of your application that mails link to, as a path or a whole
 * URL. Each gets a `token` in its query to post to the matching route.
 */
export interface AccountPages {
  /** Defaults to `/sign-up/confirm`. */
  signUp?: string;
  /** Defaults to `/sign-in/link`. */
  signIn?: string;
  /** Defaults to `/password/reset`. */
  resetPassword?: string;
  /** Defaults to `/email/confirm`. */
  changeEmail?: string;
}

interface BaseOptions<T extends AnyTable> {
  /** Your table of users, with `accountColumns()`. */
  users: T;
  /** The database it is in, such as `() => inject(Database)`. */
  database: () => AccountDatabase;
  /** What mails and authenticator apps call your application. */
  name: string;
  pages?: AccountPages;
  /** Your own words for some or all mails. */
  mails?: Partial<AccountMails<User<T>>>;
  /**
   * Hands a mail on, such as to a queue. Defaults to sending it at once with
   * the `Mailer`. Runs in the background either way, so that how long a
   * reply takes doesn't tell who has an account.
   */
  deliver?: (message: MailMessage) => Promise<unknown>;
  /** What a new password must be. Defaults to 8 to 256 characters. */
  password?: z.ZodType<string, string>;
  /**
   * How often one account can be tried to sign in to, and how many mails one
   * address can be sent, whoever asks. Defaults to 10 in 15 minutes.
   */
  attempts?: { limit: number; window: settings.Duration };
  /** How long links work. Defaults to `1h`, and to `15m` for those that sign in. */
  links?: { expireIn?: settings.Duration; signInExpireIn?: settings.Duration };
}

/** The type of a schema for the fields that signing up takes besides an email and a password. */
export type SignUpSchema<T extends AnyTable> = z.ZodObject &
  z.ZodType<SignUpFields<T>>;

/** Options of `defineAccounts()`. */
export type AccountOptions<T extends UserTable> = BaseOptions<T> &
  (object extends SignUpFields<T>
    ? {
        /** The other fields that signing up takes, or false to add users only yourself. */
        signUp?: SignUpSchema<T> | false;
      }
    : {
        /** The other fields that signing up takes, or false to add users only yourself. */
        signUp: SignUpSchema<T> | false;
      });
