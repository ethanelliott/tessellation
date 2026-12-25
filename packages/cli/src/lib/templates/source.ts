export const HELLO_APP = `import {
  provideHealthServer,
  provideMetrics,
  type Provider,
} from '@tessellation/core';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { provideDashboard } from '@tessellation/http/dashboard';

import { helloRoutes } from './hello-routes.ts';

export function appProviders(): Provider[] {
  return [
    provideHealthServer(),
    provideMetrics(),
    provideRoutes(helloRoutes),
    provideDashboard(),
    provideHttp({ prefix: '/api' }),
  ];
}
`;

export const HELLO_ROUTES = `import { routes } from '@tessellation/http';
import { z } from 'zod';

export const helloRoutes = routes('/hello', { tags: ['hello'] }, (r) => [
  r.get('/', {
    summary: 'Say hello',
    query: z.object({ name: z.string().default('world') }),
    response: z.object({ message: z.string() }),
    handler: ({ query }) => ({ message: \`Hello, \${query.name}!\` }),
  }),
]);
`;

export const HELLO_SPEC = `import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { appProviders } from './app.ts';

describe('hello', () => {
  it('greets by name', async () => {
    await using app = await createTestApplication({
      providers: appProviders(),
    });

    const response = await testClient(app).get('/api/hello', {
      query: { name: 'Ada' },
    });

    expect(await readJson(response, z.object({ message: z.string() }))).toEqual(
      { message: 'Hello, Ada!' },
    );
  });
});
`;

export const NOTES_APP = `import {
  provideHealthServer,
  provideMetrics,
  type Provider,
} from '@tessellation/core';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { provideDashboard } from '@tessellation/http/dashboard';
import { provideDatabase } from '@tessellation/__DIALECT__';

import { noteRoutes } from './note-routes.ts';
import { notes } from './schema.ts';

export function appProviders(): Provider[] {
  return [
    provideHealthServer(),
    provideMetrics(),
    provideDatabase({ tables: [notes] }),
    provideRoutes(noteRoutes),
    provideDashboard(),
    provideHttp({ prefix: '/api' }),
  ];
}
`;

export const NOTES_SCHEMA = `import { boolean, id, type Row, table, text } from '@tessellation/orm';

export const notes = table('notes', {
  id: id(),
  text: text(),
  pinned: boolean().default(false),
});

export type Note = Row<typeof notes>;
`;

export const NOTES_ROUTES = `import { inject } from '@tessellation/core';
import { created, notFound, routes } from '@tessellation/http';
import { Database } from '@tessellation/__DIALECT__';
import { z } from 'zod';

import { notes } from './schema.ts';

const Note = z
  .object({ id: z.number().int(), text: z.string(), pinned: z.boolean() })
  .meta({ id: 'Note' });

export const noteRoutes = routes('/notes', { tags: ['notes'] }, (r) => [
  r.get('/', {
    summary: 'List notes',
    response: z.array(Note),
    handler: () =>
      inject(Database)
        .from(notes)
        .find({ orderBy: { id: 'asc' } }),
  }),
  r.post('/', {
    summary: 'Add a note',
    body: z.object({ text: z.string().trim().min(1) }),
    response: { 201: Note },
    handler: async ({ body }) =>
      created(await inject(Database).from(notes).insert({ text: body.text })),
  }),
  r.get('/:id', {
    summary: 'Get a note',
    params: z.object({ id: z.coerce.number().int() }),
    response: Note,
    handler: async ({ params }) => {
      const note = await inject(Database)
        .from(notes)
        .findOne({ where: { id: params.id } });
      if (note === undefined) {
        throw notFound(\`No note \${params.id}.\`);
      }
      return note;
    },
  }),
]);
`;

export const NOTES_SPEC = `import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { appProviders } from './app.ts';

const Note = z.object({ id: z.number(), text: z.string(), pinned: z.boolean() });
__SPEC_DATABASE__
describe__SPEC_SKIP__('notes', () => {
  it('adds a note and reads it back', async () => {
    await using app = await createTestApplication({
      providers: appProviders(),
      config: { __DIALECT__: database },
    });
    const client = testClient(app);

    const response = await client.post('/api/notes', { text: 'Buy milk' });
    expect(response.status).toBe(201);
    const note = await readJson(response, Note);

    const found = await client.get(\`/api/notes/\${note.id}\`);
    expect(await readJson(found, Note)).toEqual({
      id: note.id,
      text: 'Buy milk',
      pinned: false,
    });
  });

  it('answers 404 for a missing note', async () => {
    await using app = await createTestApplication({
      providers: appProviders(),
      config: { __DIALECT__: database },
    });

    const response = await testClient(app).get('/api/notes/999999');

    expect(response.status).toBe(404);
  });
});
`;

export const SQLITE_SPEC_DATABASE = `
const database = { path: ':memory:', migrations: 'migrations' };
`;

export const SERVER_SPEC_DATABASE = `
const url = process.env['DATABASE_URL'];
const database = { url, migrations: 'migrations' };
`;

export const SERVER_SPEC_SKIP = `.skipIf(url === undefined)`;

function migration(name: string, columns: string): string {
  return `// Generated from the table definitions. Review it before it is applied.

import type { MigrationContext } from '@tessellation/__DIALECT__';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(\`create table "${name}" (
${columns}
)\`);
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(\`drop table "${name}"\`);
}
`;
}

export const SQLITE_MIGRATION = migration(
  'notes',
  `  "id" integer not null primary key autoincrement,
  "text" text not null,
  "pinned" integer not null default 0`,
);

export const POSTGRES_MIGRATION = migration(
  'notes',
  `  "id" integer generated by default as identity not null,
  "text" text not null,
  "pinned" boolean not null default false,
  constraint "notes_pkey" primary key ("id")`,
);

export const ORACLE_MIGRATION = migration(
  'NOTES',
  `  "ID" number(10) generated by default on null as identity not null,
  "TEXT" varchar2(4000) not null,
  "PINNED" boolean default false not null,
  constraint "NOTES_PKEY" primary key ("ID")`,
);
