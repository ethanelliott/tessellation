import { html, type Html } from '@tessellation/http';

/** What a mail says. */
export interface MailContent {
  readonly subject: string;
  readonly text: string;
  /** Such as `html` from `@tessellation/http` builds. */
  readonly html?: Html | string;
}

/** What a notice to a user is about. */
export interface NoticeContext<User> {
  /** The application's `name`. */
  readonly application: string;
  readonly user: User;
}

/** What a mail with a link is about. */
export interface LinkContext<User> extends NoticeContext<User> {
  /** Where the link leads, with its token. */
  readonly url: string;
}

/** Writes the mails that accounts send. */
export interface AccountMails<User> {
  /** To someone who signed up, to confirm the address. */
  signUp: (context: Omit<LinkContext<User>, 'user'>) => MailContent;
  /** To a user whose address someone signs up with, or wants to change theirs to. The link sets a new password. */
  accountExists: (context: LinkContext<User>) => MailContent;
  /** A link that signs in. */
  signIn: (context: LinkContext<User>) => MailContent;
  /** A link that sets a new password. */
  resetPassword: (context: LinkContext<User>) => MailContent;
  /** To the new address, to confirm it. */
  changeEmail: (context: LinkContext<User>) => MailContent;
  passwordChanged: (context: NoticeContext<User>) => MailContent;
  /** To the old address. The user has the new one. */
  emailChanged: (context: NoticeContext<User>) => MailContent;
  twoFactorOn: (context: NoticeContext<User>) => MailContent;
  twoFactorOff: (context: NoticeContext<User>) => MailContent;
}

const NOT_YOU = 'If it was not you, set a new password now.';

export const defaultMails: AccountMails<unknown> = {
  signUp: ({ application, url }) =>
    withLink({
      subject: `Welcome to ${application}`,
      text: `Confirm your address to finish signing up to ${application}. If you didn't sign up, ignore this.`,
      action: 'Confirm address',
      url,
    }),
  accountExists: ({ application, url }) =>
    withLink({
      subject: `You already have a ${application} account`,
      text: `Someone, probably you, gave this address to ${application}, but it already has an account. Sign in with it, or set a new password if you forgot yours.`,
      action: 'Set a new password',
      url,
    }),
  signIn: ({ application, url }) =>
    withLink({
      subject: `Sign in to ${application}`,
      text: `Here is your link to sign in to ${application}. It works once. If you didn't ask for it, ignore this.`,
      action: 'Sign in',
      url,
    }),
  resetPassword: ({ application, url }) =>
    withLink({
      subject: `Set a new ${application} password`,
      text: `Someone, probably you, asked to set a new password for your ${application} account. If it was not you, ignore this.`,
      action: 'Set a new password',
      url,
    }),
  changeEmail: ({ application, url }) =>
    withLink({
      subject: `Confirm your new address for ${application}`,
      text: `Confirm this address to use it for your ${application} account.`,
      action: 'Confirm address',
      url,
    }),
  passwordChanged: ({ application }) =>
    notice(
      `Your ${application} password was changed`,
      `The password of your ${application} account was changed. ${NOT_YOU}`,
    ),
  emailChanged: ({ application }) =>
    notice(
      `Your ${application} address was changed`,
      `Your ${application} account now uses another email address. If it was not you, contact us now.`,
    ),
  twoFactorOn: ({ application }) =>
    notice(
      `Two-factor codes are on for ${application}`,
      `Your ${application} account now asks for a code when you sign in. ${NOT_YOU}`,
    ),
  twoFactorOff: ({ application }) =>
    notice(
      `Two-factor codes are off for ${application}`,
      `Your ${application} account no longer asks for a code when you sign in. ${NOT_YOU}`,
    ),
};

interface Linked {
  readonly subject: string;
  readonly text: string;
  readonly action: string;
  readonly url: string;
}

function withLink({ subject, text, action, url }: Linked): MailContent {
  return {
    subject,
    text: `${text}\n\n${action}: ${url}\n`,
    html: html`<p>${text}</p>
      <p><a href="${url}">${action}</a></p>`,
  };
}

function notice(subject: string, text: string): MailContent {
  return { subject, text: `${text}\n`, html: html`<p>${text}</p>` };
}
