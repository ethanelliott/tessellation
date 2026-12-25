/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types -- the types list every route for createClient(), which only inference can write. */
import { inject } from '@tessellation/core';
import {
  authenticated,
  forbidden,
  noContent,
  principal,
  rateLimit,
  type RateLimitOptions,
  type Reply,
  reply,
  routes,
  type SessionPrincipal,
  signIn,
  signOut,
} from '@tessellation/http';
import { z } from 'zod';

import type { SignInResult } from './accounts.js';
import type { SignUpFields, User, UserTable } from './columns.js';
import type { AccountsToken } from './define.js';

/** Options of `accountRoutes()`. */
export interface AccountRoutesOptions<T extends UserTable> {
  /** Who a user is once signed in, such as with roles. Defaults to only the user's id. */
  principal?: (
    user: User<T>,
  ) => Partial<SessionPrincipal> | Promise<Partial<SessionPrincipal>>;
  /** How often one address may call these routes. Defaults to 60 times a minute. */
  limit?: Pick<RateLimitOptions, 'limit' | 'window'>;
}

const Email = z.string().trim().max(254).pipe(z.email());
const NewPassword = z.string().min(8).max(256);
const Password = z.string().max(1024);
const Code = z.string().min(1).max(64);
const Token = z.string().min(1).max(8192);

const SignedIn = z.object({
  status: z
    .enum(['signed_in', 'code_needed'])
    .describe('Whether it takes a two-factor code to finish signing in.'),
  challenge: z
    .string()
    .optional()
    .describe('To send with the two-factor code, when one is needed.'),
});
const RecoveryCodes = z.object({ recoveryCodes: z.array(z.string()) });

type SignedInBody = z.infer<typeof SignedIn>;

/**
 * Routes under `/account` to sign up, in and out, and to change an address, a password and
 * two-factor codes. They start sessions, so list `sessionAuth()` in
 * `provideAuth()`.
 *
 * ```ts
 * export const memberRoutes =
 *   accountRoutes(Members, { principal: ({ role }) => ({ roles: [role] }) });
 * ```
 */
export function accountRoutes<T extends UserTable>(
  token: AccountsToken<T>,
  { principal: describe, limit }: AccountRoutesOptions<T> = {},
) {
  const limited = rateLimit({
    name: 'accounts',
    limit: 60,
    window: '1m',
    ...limit,
  });
  const context: AccountRoutesContext<T> = {
    token,
    password: token.password ?? NewPassword,
    start: async (user) => {
      await signIn({ ...(await describe?.(user)), id: user.id });
      return { status: 'signed_in' };
    },
  };
  return routes(
    '/account',
    { tags: ['Account'], middleware: [limited] },
    (r) => [
      signUpRoutes(context),
      signInRoutes(context),
      r.post('/sign-out', {
        summary: 'Sign out',
        handler: async () => {
          await signOut();
          return noContent();
        },
      }),
      passwordRoutes(context),
      emailRoutes(context),
      twoFactorRoutes(context),
    ],
  );
}

interface AccountRoutesContext<T extends UserTable> {
  readonly token: AccountsToken<T>;
  readonly password: z.ZodType<string, string>;
  readonly start: (user: User<T>) => Promise<SignedInBody>;
}

function signUpRoutes<T extends UserTable>({
  token,
  password,
  start,
}: AccountRoutesContext<T>) {
  return routes('/sign-up', (r) => [
    r.post('/', {
      summary: 'Sign up',
      description: 'Mails a link to confirm the address.',
      body: signUpBody(token, password),
      response: { 202: z.undefined() },
      handler: async ({ body }) => {
        if (token.signUp === false) {
          throw forbidden('Signing up is closed.', {
            code: 'sign_up_closed',
          });
        }
        await inject(token).signUp(body);
        return accepted();
      },
    }),
    r.post('/confirm', {
      summary: 'Confirm the address',
      body: z.object({ token: Token }),
      response: SignedIn,
      handler: async ({ body }) =>
        start(await inject(token).confirmSignUp(body.token)),
    }),
  ]);
}

function signInRoutes<T extends UserTable>({
  token,
  start,
}: AccountRoutesContext<T>) {
  return routes('/sign-in', (r) => [
    r.post('/', {
      summary: 'Sign in with a password',
      body: z.object({ email: Email, password: Password }),
      response: SignedIn,
      handler: async ({ body }) =>
        admitted(start, await inject(token).signIn(body)),
    }),
    r.post('/code', {
      summary: 'Finish signing in with a two-factor code',
      body: z.object({ challenge: Token, code: Code }),
      response: SignedIn,
      handler: async ({ body: { challenge, code } }) =>
        start(await inject(token).answerChallenge(challenge, code)),
    }),
    r.post('/link', {
      summary: 'Mail a link that signs in',
      body: z.object({ email: Email }),
      response: { 202: z.undefined() },
      handler: async ({ body }) => {
        await inject(token).requestSignInLink(body.email);
        return accepted();
      },
    }),
    r.post('/link/confirm', {
      summary: 'Sign in with a link',
      body: z.object({ token: Token }),
      response: SignedIn,
      handler: async ({ body }) =>
        admitted(start, await inject(token).signInWithLink(body.token)),
    }),
  ]);
}

function passwordRoutes<T extends UserTable>({
  token,
  password,
  start,
}: AccountRoutesContext<T>) {
  return routes('/password', (r) => [
    r.post('/reset', {
      summary: 'Mail a link to set a new password',
      body: z.object({ email: Email }),
      response: { 202: z.undefined() },
      handler: async ({ body }) => {
        await inject(token).requestPasswordReset(body.email);
        return accepted();
      },
    }),
    r.post('/reset/confirm', {
      summary: 'Set a new password with a link',
      body: z.object({ token: Token, password }),
      response: SignedIn,
      handler: async ({ body }) =>
        admitted(
          start,
          await inject(token).resetPassword(body.token, body.password),
        ),
    }),
    r.put('/', {
      summary: 'Change the password',
      description: 'Ends every other session.',
      middleware: [authenticated()],
      body: z.object({ current: Password, next: password }),
      handler: async ({ body }) => {
        await start(await inject(token).changePassword(principal().id, body));
        return noContent();
      },
    }),
  ]);
}

function emailRoutes<T extends UserTable>({ token }: AccountRoutesContext<T>) {
  return routes('/email', (r) => [
    r.post('/', {
      summary: 'Change the address',
      description: 'Mails a link to the new address to confirm it.',
      middleware: [authenticated()],
      body: z.object({ email: Email, password: Password.optional() }),
      response: { 202: z.undefined() },
      handler: async ({ body }) => {
        await inject(token).requestEmailChange(principal().id, body);
        return accepted();
      },
    }),
    r.post('/confirm', {
      summary: 'Confirm the new address',
      body: z.object({ token: Token }),
      handler: async ({ body }) => {
        await inject(token).confirmEmailChange(body.token);
        return noContent();
      },
    }),
  ]);
}

function twoFactorRoutes<T extends UserTable>({
  token,
}: AccountRoutesContext<T>) {
  return routes('/two-factor', { middleware: [authenticated()] }, (r) => [
    r.post('/', {
      summary: 'Start to turn on two-factor codes',
      response: z.object({
        uri: z.string().describe('To show as a QR code.'),
        secret: z.string(),
        setup: z.string().describe('To send with the first code.'),
      }),
      handler: async () => inject(token).twoFactor.start(principal().id),
    }),
    r.post('/confirm', {
      summary: 'Turn on two-factor codes',
      body: z.object({ setup: Token, code: Code }),
      response: RecoveryCodes,
      handler: async ({ body }) => ({
        recoveryCodes: [
          ...(await inject(token).twoFactor.enable(principal().id, body)),
        ],
      }),
    }),
    r.post('/recovery-codes', {
      summary: 'Replace the recovery codes',
      body: z.object({ code: Code }),
      response: RecoveryCodes,
      handler: async ({ body }) => ({
        recoveryCodes: [
          ...(await inject(token).twoFactor.replaceRecoveryCodes(
            principal().id,
            body.code,
          )),
        ],
      }),
    }),
    r.post('/off', {
      summary: 'Turn off two-factor codes',
      body: z.object({ code: Code }),
      handler: async ({ body }) => {
        await inject(token).twoFactor.disable(principal().id, body.code);
        return noContent();
      },
    }),
  ]);
}

function accepted(): Reply<undefined, 202> {
  return reply(202, undefined);
}

function signUpBody<T extends UserTable>(
  { signUp }: AccountsToken<T>,
  password: z.ZodType<string, string>,
): z.ZodType<
  SignUpFields<T> & { email: string; password?: string | undefined }
> {
  const fields =
    signUp === false || signUp === undefined ? z.object({}) : signUp;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- defineAccounts() only takes a schema for the fields of T.
  return fields.extend({
    email: Email,
    password: password.optional(),
  }) as ReturnType<typeof signUpBody<T>>;
}

async function admitted<U>(
  start: (user: U) => Promise<SignedInBody>,
  result: SignInResult<U>,
): Promise<SignedInBody> {
  return result.status === 'signed_in' ? start(result.user) : result;
}
