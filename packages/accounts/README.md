# @tessellation/accounts

User accounts for [Tessellation](../../README.md): sign-up, sign-in with a password
or a mailed link, password reset, changing an address, two-factor codes, and API
keys for their programs. The users live in your own table, and everything runs in
your application. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http @tessellation/orm @tessellation/mail @tessellation/accounts zod
```

- [Setting up](#setting-up)
- [Routes](#routes)
- [Mails and pages](#mails-and-pages)
- [Two-factor codes](#two-factor-codes)
- [API keys](#api-keys)
- [Your own code](#your-own-code)
- [What it guards against](#what-it-guards-against)

## Setting up

Put `accountColumns()` in your table of users, and define the accounts over it:

```ts
import {
  accountColumns,
  accountRoutes,
  defineAccounts,
} from '@tessellation/accounts';

export const users = table('users', {
  id: uuid().primaryKey().defaultFn(randomUUID),
  ...accountColumns(),
  name: text(),
  role: text().default('member'),
});

export const Members = defineAccounts({
  users,
  database: () => inject(Database),
  name: 'Harbour',
  signUp: z.object({ name: z.string().min(1).max(100) }),
});

export const memberRoutes = accountRoutes(Members, {
  principal: ({ role }) => ({ roles: [role] }),
});

export const app = defineApplication({
  name: 'harbour',
  providers: [
    provideDatabase({ tables: [users] }),
    provideEncryption(),
    provideMail(),
    provideAuth(sessionAuth()),
    provideRoutes(memberRoutes),
    provideHttp(),
  ],
});
```

- `signUp` is a schema for the fields that a new user gives besides an email and
  a password. TypeScript asks for every column that has no default. Leave out
  what users shouldn't choose, such as `role` here. `signUp: false` closes
  signing up.
- `principal` says who a user is once signed in, such as with roles or a tenant.
- `provideEncryption()` protects the links and the two-factor secrets, and
  `http.publicUrl` says where the links lead. When you run several instances, keep
  [sessions](../redis#sessions) and [rate limits](../redis#rate-limits) in Redis.
- `password` is a schema for new passwords, 8 to 256 characters by default. It
  can be asynchronous, to look a password up in a list of leaked ones.

## Routes

`accountRoutes()` has these under `/account`. Place it in another tree to put it
elsewhere.

| Route                             | Body                                 | Answer                                   |
| --------------------------------- | ------------------------------------ | ---------------------------------------- |
| `POST /sign-up`                   | `email`, `password`, your own fields | 202, and mails a link                    |
| `POST /sign-up/confirm`           | `token`                              | Makes the account and signs in           |
| `POST /sign-in`                   | `email`, `password`                  | Signs in, or asks for a code             |
| `POST /sign-in/code`              | `challenge`, `code`                  | Signs in                                 |
| `POST /sign-in/link`              | `email`                              | 202, and mails a link                    |
| `POST /sign-in/link/confirm`      | `token`                              | Signs in, or asks for a code             |
| `POST /sign-out`                  |                                      | 204                                      |
| `POST /password/reset`            | `email`                              | 202, and mails a link                    |
| `POST /password/reset/confirm`    | `token`, `password`                  | Signs in, or asks for a code             |
| `PUT /password`                   | `current`, `next`                    | 204, and ends the other sessions         |
| `POST /email`                     | `email`, `password` if there is one  | 202, and mails a link to the new address |
| `POST /email/confirm`             | `token`                              | 204                                      |
| `POST /two-factor`                |                                      | `uri`, `secret` and `setup`              |
| `POST /two-factor/confirm`        | `setup`, `code`                      | `recoveryCodes`                          |
| `POST /two-factor/recovery-codes` | `code`                               | New `recoveryCodes`                      |
| `POST /two-factor/off`            | `code`                               | 204                                      |

Those that sign in answer `{ "status": "signed_in" }` with the session's cookie,
or `{ "status": "code_needed", "challenge": "..." }`. Errors have a `code`, such
as `wrong_credentials`, `invalid_link`, `wrong_code` and `too_many_attempts`.
The routes are typed for `createClient()` and documented in OpenAPI.

One address may call them 60 times a minute; change that with `limit`, or with
`http.rateLimits.accounts` in the configuration.

## Mails and pages

A mail links to a page of yours, with a `token` in the query. The page posts the
token to the matching route once the user presses a button, so that a mail
scanner that opens links doesn't use them up:

```ts
defineAccounts({
  // ...
  pages: {
    signUp: '/welcome', // defaults to /sign-up/confirm
    signIn: '/enter', // /sign-in/link
    resetPassword: '/new-password', // /password/reset
    changeEmail: '/settings/email', // /email/confirm
  },
  mails: {
    signIn: ({ application, user, url }) => ({
      subject: `Hello ${user.name}`,
      text: `Sign in to ${application}: ${url}`,
      html: html`<p>Hello ${user.name},</p>
        <p><a href="${url}">Sign in</a></p>`,
    }),
  },
  links: { expireIn: '1h', signInExpireIn: '15m' },
});
```

Mails you don't write have plain English texts. Those without a link tell a user
that the password, the address or the two-factor codes changed.

Mails go out in the background. To send them from a queue, which tries again
after a failure, set `deliver`:

```ts
export const Mails = defineQueue<StoredMail>('mails');

defineAccounts({
  // ...
  deliver: (message) => inject(Mails).add(storedMail(message)),
});
```

## Two-factor codes

`POST /two-factor` starts: show the `uri` as a QR code, and send the first code
of the authenticator app with the `setup` it returned to `/two-factor/confirm`.
Show the `recoveryCodes` in the answer once; each signs in one time without the
app. From then on every way to sign in asks for a code, after a new password
too.

The secret is stored encrypted, and recovery codes as hashes.

## API keys

`defineApiKeys()` lets your users make keys for their own programs. It works
without `defineAccounts()` too:

```ts
import {
  apiKeyRoutes,
  apiKeyTable,
  defineApiKeys,
} from '@tessellation/accounts';

export const Keys = defineApiKeys({
  database: () => inject(Database),
  prefix: 'harbour',
  scopes: ['orders:read', 'orders:write'],
  owner: async (id) => {
    const user = await inject(Database).from(users).findOne({ id });
    return user && { roles: [user.role] };
  },
});

export const orderRoutes = routes(
  '/orders',
  { middleware: [authenticated()] },
  (r) => [
    r.get('/', { middleware: [Keys.accept('orders:read')], handler: list }),
    r.post('/', { middleware: [Keys.accept('orders:write')], handler: add }),
    r.delete('/:id', { handler: remove }), // no key can do this
  ],
);

export const app = defineApplication({
  providers: [
    provideDatabase({ tables: [users, apiKeyTable] }),
    provideAuth(sessionAuth(), Keys.auth()),
    provideRoutes(orderRoutes, apiKeyRoutes(Keys)),
    // ...
  ],
});
```

Clients send the key in `x-api-key`. The principal is the key's owner, with
the key's `id`, `name` and `scopes` in `principal().claims.apiKey`.

- **A key works only on routes with `accept()`.** Every other route answers it
  with 403, so a route you forget is closed to keys rather than open. The routes
  of accounts and of the keys themselves take none.
- **Scopes** limit a key further. `accept('orders:read')` asks for that scope,
  and `accept()` for none. Someone who signed in needs no scopes.
- **`owner`** runs on every request with a key, so the roles are those the owner
  has now. Return undefined for a user who was deleted or blocked, and their
  keys stop working.
- **`maxAge`**, such as `90d`, makes every key expire. An owner can have 100
  keys; change that with `limit`.

`apiKeyRoutes()` has these under `/api-keys`, for signed-in users:

| Route         | Body                                       | Answer                               |
| ------------- | ------------------------------------------ | ------------------------------------ |
| `GET /`       |                                            | The user's keys, without the secrets |
| `POST /`      | `name`, `scopes`, `expiresAt` if it has to | 201, with the `key`                  |
| `DELETE /:id` |                                            | 204, and the key stops working       |

Show the `key` when it is made: only a hash is stored, with its last characters
as a `hint`. The list says when each key was last used, to the minute. Making and
revoking keys is recorded with [`audit()`](../core#audit-log).

For keys that belong to a team, say which with
`apiKeyRoutes(Keys, { ownerId: () => currentTeam() })`, and check there that the
user may manage its keys. `owner` then finds the team.

To limit how often each owner calls, use `rateLimit({ by: 'principal', ... })`.
In your own code, `inject(Keys)` has `create()`, `list()`, `revoke()` and
`revokeAll()`.

## Your own code

Inject what `defineAccounts()` returned for the same things without HTTP:

```ts
const members = inject(Members);

await members.byEmail('ada@example.com');
await members.requestPasswordReset(user.email);
```

It returns users without their password hash and secrets. Read and change your
own columns with the ORM as usual. `email` is stored in lower case, so do that
too when you add users yourself. Give an added user no `passwordHash`, and send
a mail with `requestPasswordReset()` to choose one, or `hashPassword()` one
that you import.

To delete a user, delete the row, and end the sessions with
`inject(SESSION_STORE).deleteFor(id)`. End their API keys with
`inject(Keys).revokeAll(id)`.

An application can have several kinds of account, such as staff and customers,
each with a table and a `defineAccounts()` of its own. Links of one don't work
for another. Tell them apart in `principal`, and place each `accountRoutes()`
under a path of its own.

In tests, `provideTestMail()` keeps the mails, and `totpCode(secret)` from
`@tessellation/http/testing` is what an authenticator app would show.

## What it guards against

- **Finding out who has an account:** signing up, and asking for a link, answer
  the same for every address and take as long. The mail tells the difference.
- **Taking someone's address:** there is no account until the link in the mail is
  used, and nothing is stored before that.
- **Guessing:** 10 tries in 15 minutes for one account, whoever makes them, and
  as many mails to one address. Change that with `attempts`. Someone can use up
  the tries of another user, who can then still sign in with a link.
- **Stolen links and codes:** each works once. A new password or address ends
  the links sent before it.
- **Stolen sessions:** a new password ends them all. Changing the password or the
  address takes the password. A user without one gets a notice at the old
  address.
