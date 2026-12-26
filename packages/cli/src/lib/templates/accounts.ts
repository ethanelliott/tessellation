export const OWNED_SCHEMA = `import { randomUUID } from 'node:crypto';

import { accountColumns } from '@tessellation/accounts';
import {
  boolean,
  id,
  oneOf,
  relations,
  type Row,
  table,
  text,
  uuid,
} from '@tessellation/orm';

export const users = table('users', {
  id: uuid().primaryKey().defaultFn(randomUUID),
  ...accountColumns(),
  name: text(),
  role: oneOf(['member', 'admin']).default('member'),
});

export type User = Row<typeof users>;

const noteTable = table('notes', {
  id: id(),
  ownerId: uuid(),
  text: text(),
  pinned: boolean().default(false),
});

export const notes = relations(noteTable, (r) => ({
  owner: r.one(users, 'ownerId', { onDelete: 'cascade' }),
}));

export type Note = Row<typeof notes>;
`;

export const ACCOUNTS = `import { accountRoutes, defineAccounts } from '@tessellation/accounts';
import { inject } from '@tessellation/core';
import { Database } from '@tessellation/__DIALECT__';
import { z } from 'zod';

__MAILS_IMPORT__import { users } from './schema.ts';

export const Members = defineAccounts({
  users,
  database: () => inject(Database),
  name: '__NAME__',
  signUp: z.object({ name: z.string().trim().min(1).max(100) }),__DELIVER__
});

export const memberRoutes = accountRoutes(Members, {
  principal: ({ role }) => ({ roles: [role] }),
});
`;

export const ACCOUNT_PAGES = `import { type Html, html, principal, routes } from '@tessellation/http';

interface Form {
  title: string;
  action: string;
  fields: Html[];
  done?: string;
}

const email = html\`<label>
  Email <input name="email" type="email" autocomplete="email" required />
</label>\`;

const name = html\`<label>
  Name <input name="name" autocomplete="name" required />
</label>\`;

const password = html\`<label>
  Password
  <input
    name="password"
    type="password"
    autocomplete="current-password"
    required
  />
</label>\`;

const newPassword = html\`<label>
  New password
  <input
    name="password"
    type="password"
    autocomplete="new-password"
    minlength="8"
    required
  />
</label>\`;

const signInLinks = html\`<p>
  <a href="/sign-up">Make an account</a> · <a href="/password">Forgot it?</a>
</p>\`;

function page(title: string, content: Html): Html {
  return html\`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width" />
        <title>\${title} · __NAME__</title>
        <link rel="stylesheet" href="/assets/account.css" />
        <script type="module" src="/assets/account.js"></script>
      </head>
      <body>
        <main>
          <h1>\${title}</h1>
          \${content}
        </main>
      </body>
    </html>\`;
}

function form({ title, action, fields, done }: Form): Html {
  return html\`<form method="post" action="/api/account\${action}" data-done="\${done ?? ''}">
    <div>\${fields}</div>
    <button>\${title}</button>
    <p role="status"></p>
  </form>\`;
}

function home(): Html {
  if (principal({ optional: true }) === undefined) {
    return html\`<p>
      <a href="/sign-in">Sign in</a> · <a href="/sign-up">Make an account</a>
    </p>\`;
  }
  return html\`<p>You are signed in.__ADMIN_LINK__</p>
    \${form({ title: 'Sign out', action: '/sign-out', fields: [] })}\`;
}

export const accountPages = routes('/', { hidden: true }, (r) => {
  const formPage = (path: string, options: Form, more?: Html) =>
    r.get(path, {
      handler: () => page(options.title, html\`\${form(options)}\${more}\`),
    });
  return [
    r.get('/', { handler: () => page('__NAME__', home()) }),
    formPage(
      '/sign-in',
      { title: 'Sign in', action: '/sign-in', fields: [email, password] },
      signInLinks,
    ),
    formPage('/sign-in/link', {
      title: 'Sign in',
      action: '/sign-in/link/confirm',
      fields: [],
    }),
    formPage('/sign-up', {
      title: 'Make an account',
      action: '/sign-up',
      fields: [name, email, newPassword],
      done: 'Open the link in the mail we sent you.',
    }),
    formPage('/sign-up/confirm', {
      title: 'Confirm your address',
      action: '/sign-up/confirm',
      fields: [],
    }),
    formPage('/password', {
      title: 'Choose a new password',
      action: '/password/reset',
      fields: [email],
      done: 'Open the link in the mail we sent you.',
    }),
    formPage('/password/reset', {
      title: 'Save the new password',
      action: '/password/reset/confirm',
      fields: [newPassword],
    }),
    formPage('/email/confirm', {
      title: 'Confirm your new address',
      action: '/email/confirm',
      fields: [],
      done: 'Your address is changed.',
    }),
  ];
});
`;

export const ACCOUNT_SCRIPT = `const query = new URLSearchParams(location.search);

function nextPage() {
  const next = new URL(query.get('next') || '/', location.origin);
  return next.origin === location.origin ? next.href : '/';
}

function bodyOf(form) {
  const body = Object.fromEntries(new FormData(form));
  const token = query.get('token');
  return JSON.stringify(token === null ? body : { ...body, token });
}

function askForCode(form, challenge) {
  const code = document.createElement('input');
  code.name = 'code';
  code.autocomplete = 'one-time-code';
  code.required = true;
  const hidden = document.createElement('input');
  hidden.type = 'hidden';
  hidden.name = 'challenge';
  hidden.value = challenge;
  const label = document.createElement('label');
  label.append('Code of your authenticator app ', code);
  form.firstElementChild.replaceChildren(label, hidden);
  form.setAttribute('action', '/api/account/sign-in/code');
  code.focus();
}

async function send(form) {
  const response = await fetch(form.getAttribute('action'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: bodyOf(form),
  });
  const text = await response.text();
  const answer = text === '' ? {} : JSON.parse(text);
  if (!response.ok) {
    return answer.detail ?? answer.title ?? 'That did not work.';
  }
  if (answer.status === 'code_needed') {
    askForCode(form, answer.challenge);
    return '';
  }
  if (form.dataset.done === '') {
    location.assign(nextPage());
  }
  return form.dataset.done;
}

for (const form of document.querySelectorAll('form')) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const status = form.querySelector('[role=status]');
    status.textContent = '';
    status.textContent = await send(form).catch(() => 'That did not work.');
  });
}
`;

export const ACCOUNT_STYLE = `:root {
  color-scheme: light dark;
  font: 16px/1.5 system-ui, sans-serif;
}

main {
  max-width: 22rem;
  margin: 10vh auto;
  padding: 0 1rem;
}

label {
  display: block;
  margin-bottom: 1rem;
}

input,
button {
  box-sizing: border-box;
  width: 100%;
  padding: 0.5rem;
  font: inherit;
}
`;

export const OWNED_ROUTES = `import { inject } from '@tessellation/core';
import {
  authenticated,
  created,
  notFound,
  principal,
  routes,
} from '@tessellation/http';
import { Database } from '@tessellation/__DIALECT__';
import { z } from 'zod';

__JOBS_IMPORT__import { notes } from './schema.ts';

const Note = z
  .object({ id: z.number().int(), text: z.string(), pinned: z.boolean() })
  .meta({ id: 'Note' });

export const noteRoutes = routes(
  '/notes',
  { tags: ['notes'], middleware: [authenticated()] },
  (r) => [
    r.get('/', {
      summary: 'List your notes',
      response: z.array(Note),
      handler: () =>
        inject(Database)
          .from(notes)
          .find({ where: { ownerId: principal().id }, orderBy: { id: 'asc' } }),
    }),
    r.post('/', {
      summary: 'Add a note',
      body: z.object({ text: z.string().trim().min(1) }),
      response: { 201: Note },
      handler: __ADD_NOTE__,
    }),
    r.get('/:id', {
      summary: 'Get a note of yours',
      params: z.object({ id: z.coerce.number().int() }),
      response: Note,
      handler: async ({ params }) => {
        const note = await inject(Database)
          .from(notes)
          .findOne({ where: { id: params.id, ownerId: principal().id } });
        if (note === undefined) {
          throw notFound(\`No note \${params.id}.\`);
        }
        return note;
      },
    }),
  ],
);
`;

export const OWNED_SPEC = `import { randomUUID } from 'node:crypto';

import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { testClient } from '@tessellation/http/testing';
import { provideTestMail, TestMailbox } from '@tessellation/mail';
import { describe, expect, it, vi } from 'vitest';

import { appProviders } from './app.ts';
__SPEC_DATABASE__
const mailbox = new TestMailbox();

function start(): Promise<TestApplication> {
  return createTestApplication({
    providers: [...appProviders(), provideTestMail(mailbox)],
    config: {
      __DIALECT__: database,
      http: { publicUrl: 'https://notes.example.com' },
      mail: { from: 'hello@example.com' },
    },
  });
}

async function mailedToken(address: string): Promise<string> {
  const mail = await vi.waitFor(() => {
    const [first] = mailbox.to(address);
    expect(first).toBeDefined();
    return first;
  });
  return /token=([^\\s"]+)/.exec(mail?.text ?? '')?.[1] ?? '';
}

async function signUp(app: TestApplication): Promise<string> {
  const client = testClient(app);
  const email = \`\${randomUUID()}@example.com\`;
  const account = { name: 'Ada', email, password: 'correct horse battery' };
  await client.post('/api/account/sign-up', account);
  const token = await mailedToken(email);
  const response = await client.post('/api/account/sign-up/confirm', { token });
  expect(response.status).toBe(200);
  return response.headers.getSetCookie().join('; ');
}

describe__SPEC_SKIP__('notes', () => {
  it('keeps the notes of one user from another', async () => {
    await using app = await start();
    const client = testClient(app);
    const ada = { headers: { cookie: await signUp(app) } };
    const bo = { headers: { cookie: await signUp(app) } };

    const added = await client.post('/api/notes', { text: 'Buy milk' }, ada);
    expect(added.status).toBe(201);
    const note = await added.json();

    expect(await (await client.get('/api/notes', ada)).json()).toEqual([note]);
    expect(await (await client.get('/api/notes', bo)).json()).toEqual([]);
  });

  it('asks who is calling', async () => {
    await using app = await start();

    const response = await testClient(app).get('/api/notes');

    expect(response.status).toBe(401);
  });
});
`;

export const ADMIN = `

import { adminRoutes, adminTable } from '@tessellation/admin';
import { inject, provideCommand } from '@tessellation/core';
import { requireRoles } from '@tessellation/http';
import { Database } from '@tessellation/__DIALECT__';

import { notes, users } from './schema.ts';

export const adminSite = adminRoutes('/admin', {
  tables: [
    adminTable(users, {
      list: ['name', 'email', 'role', 'signedInAt'],
      readOnly: ['email', 'signedInAt'],
      hide: ['totpStep'],
      create: false,
    }),
    notes,
  ],
  database: () => inject(Database),
  middleware: [requireRoles('admin')],
  signInPage: '/sign-in',
});

export const makeAdmin = provideCommand({
  name: 'make-admin',
  description: 'Lets a user into /admin, from the next time they sign in',
  usage: '<email>',
  run: async ({ args: [email = ''] }) => {
    const changed = await inject(Database)
      .from(users)
      .update({ email: email.toLowerCase() }, { role: 'admin' });
    if (changed.length === 0) {
      throw new Error(\`No user has the address "\${email}".\`);
    }
  },
});
`;
