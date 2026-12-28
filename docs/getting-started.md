# Getting started

This guide builds a small notes API one step at a time: routes,
configuration, a SQLite database with migrations, a service, tests and
production probes. The app runs at the end of every step.

You need Node.js 26 or later. Node runs TypeScript directly, so there is no
build step. Import your own files with their `.ts` extension.

## 1. Create the project

`pnpm dlx @tessellation/cli new notes` creates the finished app of this guide
in one step, with `pnpm dev` to run it and restart it on changes. `--accounts`,
`--admin` and `--jobs` [add more](../packages/cli#tessellation-new) to it. To build it
yourself instead, step by step:

```sh
mkdir notes && cd notes
pnpm init
pnpm add @tessellation/core @tessellation/http @tessellation/orm @tessellation/sqlite zod
pnpm add uWebSockets.js@https://codeload.github.com/uNetworking/uWebSockets.js/tar.gz/c452ac24524cac8eedc6c08b3025038c6e349712
pnpm add -D @tessellation/cli typescript vitest @types/node
```

uWebSockets.js is the [faster server](../packages/http#the-faster-server) of
`@tessellation/http`. It is optional, and comes from GitHub since it isn't on npm.

Make it an ES module project with scripts to start and test it. In
`package.json`:

```json
{
  "name": "notes",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node --enable-source-maps src/main.ts",
    "test": "vitest run"
  }
}
```

`tsconfig.json` only type-checks; Node runs the files as they are:

```json
{
  "compilerOptions": {
    "target": "esnext",
    "module": "nodenext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "migrations"]
}
```

## 2. Serve a route

An application is a name and a list of providers. `src/app.ts` describes it, so the
tests in step 6 can start the same one:

```ts
import { defineApplication } from '@tessellation/core';
import { provideHttp, provideRoutes, routes } from '@tessellation/http';

const helloRoutes = routes('/hello', (r) => [
  r.get('/', { handler: () => ({ message: 'Hello' }) }),
]);

export const app = defineApplication({
  name: 'notes',
  providers: [provideRoutes(helloRoutes), provideHttp()],
});
```

`src/main.ts` starts it, and stops it gracefully on `SIGTERM` or `SIGINT`:

```ts
import { bootstrapApplication } from '@tessellation/core';

import { app } from './app.ts';

await bootstrapApplication(app);
```

```sh
pnpm start
curl localhost:8080/hello
# {"message":"Hello"}
```

The server listens on port 8080 by default. Logs are JSON lines, or readable
text when the output is a terminal. With `http.docs.enabled` set, as in the
next step, Swagger UI for every route is at http://localhost:8080/docs.

## 3. Configure it

Configuration lives in `config/application.yaml`. Every setting in code is a
default that this file overrides, and `${env:NAME:-default}` reads the
environment:

```yaml
http:
  port: ${env:PORT:-3000}
  docs:
    enabled: true

sqlite:
  path: ${env:DATA_DIR:-data}/notes.db
  migrations: migrations

notes:
  maxLength: 500
```

A config section of your own is defined once and injected where it's needed.
Create `src/config.ts`:

```ts
import { defineConfig, settings } from '@tessellation/core';

export const NotesConfig = defineConfig('notes', {
  maxLength: settings.integer(1, 100_000).default(1000),
});
```

Every section is validated before the application starts. Unknown keys and
invalid values fail the start, all reported together and each with where it
came from:

```sh
PORT=eighty pnpm start
# ConfigError: Invalid configuration (profiles: none):
#   http.port  Expected an integer from 0 to 65535. (config/application.yaml, env PORT)
```

`TESSELLATION_PROFILES=prod` merges `config/application-prod.yaml` over
`application.yaml`: set `http.docs.enabled: false` there to keep Swagger UI
out of production. See [configuration](../packages/core#configuration) for
profiles, secrets from files and Standard Schema sections such as Zod.

## 4. Add a database

Define the table in `src/schema.ts`:

```ts
import { boolean, id, type Row, table, text } from '@tessellation/orm';

export const notes = table('notes', {
  id: id(),
  text: text(),
  pinned: boolean().default(false),
});

export type Note = Row<typeof notes>;
```

Then generate its migration. The command reads the tables in `src/schema.ts` and
the `sqlite` section of the config files, so it writes to `migrations/`:

```sh
pnpm exec tessellation db generate create_notes
# Wrote migrations/0001_create_notes.ts
```

```ts
// Generated from the table definitions. Review it before it is applied.

import type { MigrationContext } from '@tessellation/sqlite';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(`create table "notes" (
  "id" integer not null primary key autoincrement,
  "text" text not null,
  "pinned" integer not null default 0
)`);
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(`drop table "notes"`);
}
```

The application applies pending migrations when it starts. Each later change
to the tables is another `generate`. See [migrations](../packages/orm#migrations)
for `check`, `status` and `rollback`.

## 5. Write a service and its routes

Services are plain classes. The first `inject(NoteStore)` creates the one
instance, and `inject()` gives it what it needs. Create `src/note-store.ts`:

```ts
import { inject } from '@tessellation/core';
import { badRequest } from '@tessellation/http';
import { optional } from '@tessellation/orm';
import { Database } from '@tessellation/sqlite';

import { NotesConfig } from './config.ts';
import { type Note, notes } from './schema.ts';

export class NoteStore {
  private readonly db = inject(Database);
  private readonly config = inject(NotesConfig);

  list(pinned?: boolean): Promise<Note[]> {
    return this.db.from(notes).find({
      where: { pinned: optional(pinned) },
      orderBy: { id: 'asc' },
    });
  }

  get(id: number): Promise<Note> {
    return this.db.from(notes).get({ id }, { missing: `No note ${id}.` });
  }

  add(text: string): Promise<Note> {
    if (text.length > this.config.maxLength) {
      throw badRequest(
        `A note has at most ${this.config.maxLength} characters.`,
      );
    }
    return this.db.from(notes).insert({ text });
  }
}
```

- `optional()` leaves a condition out when there is no value for it. A bare
  `undefined` in a `where` throws instead of matching every row.
- `get()` finds one row by its key. When there is none it throws, which answers with
  a 404.
- Throwing `badRequest()` answers with that status and
  [problem details](../packages/http#errors).

Routes validate the request with schemas and are typed by them. A `response`
schema sends only the properties it declares and documents the route. The table
makes the schemas for its columns. Create `src/note-routes.ts`:

```ts
import { inject } from '@tessellation/core';
import { routes } from '@tessellation/http';
import { paramsSchema, rowSchema } from '@tessellation/orm/zod';
import { z } from 'zod';

import { NoteStore } from './note-store.ts';
import { notes } from './schema.ts';

const Note = rowSchema(notes, ['id', 'text', 'pinned']).meta({ id: 'Note' });

export const noteRoutes = routes('/notes', { tags: ['notes'] }, (r) => [
  r.get('/', {
    summary: 'List notes',
    query: paramsSchema(notes, ['pinned']).partial(),
    response: z.array(Note),
    handler: ({ query }) => inject(NoteStore).list(query.pinned),
  }),
  r.post('/', {
    summary: 'Add a note',
    body: z.object({ text: z.string().trim().min(1) }),
    response: { 201: Note },
    handler: ({ body }) => inject(NoteStore).add(body.text),
  }),
  r.get('/:id', {
    summary: 'Get a note',
    params: paramsSchema(notes, ['id']),
    response: Note,
    handler: ({ params }) => inject(NoteStore).get(params.id),
  }),
]);
```

The new note is sent with 201, the only status its route declares.

Replace `src/app.ts` to register the config section, the database and the
routes:

```ts
import { defineApplication, provideConfig } from '@tessellation/core';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { provideDatabase } from '@tessellation/sqlite';

import { NotesConfig } from './config.ts';
import { noteRoutes } from './note-routes.ts';
import { notes } from './schema.ts';

export const app = defineApplication({
  name: 'notes',
  providers: [
    provideConfig(NotesConfig),
    provideDatabase({ tables: [notes] }),
    provideRoutes(noteRoutes),
    provideHttp({ prefix: '/api' }),
  ],
});
```

```sh
pnpm start
curl -X POST localhost:3000/api/notes \
  -H 'content-type: application/json' -d '{"text":"Buy milk"}'
# {"id":1,"text":"Buy milk","pinned":false}
curl 'localhost:3000/api/notes?pinned=false'
curl localhost:3000/api/notes/7
# {"type":"about:blank","title":"Not Found","status":404,"code":"not_found","detail":"No note 7.",...}
```

For the next table, `pnpm exec tessellation generate resource tags name:text`
writes the table, its migration, routes and a test in this style. See
[`tessellation generate`](../packages/cli#tessellation-generate).

## 6. Test it

`createTestApplication()` starts the application with only the config you
give it: it reads no config files and no environment. Its HTTP server opens
no port, and `testClient()` sends requests in memory. Create
`src/app.spec.ts`:

```ts
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { app } from './app.ts';

const Note = z.object({
  id: z.number(),
  text: z.string(),
  pinned: z.boolean(),
});

function start(): Promise<TestApplication> {
  return createTestApplication({
    ...app,
    config: {
      sqlite: { path: ':memory:', migrations: 'migrations' },
      notes: { maxLength: 20 },
    },
  });
}

describe('notes', () => {
  it('adds and lists notes', async () => {
    await using running = await start();
    const client = testClient(running);

    const response = await client.post('/api/notes', { text: 'Buy milk' });
    expect(response.status).toBe(201);
    const note = await readJson(response, Note);
    expect(note).toEqual({ id: 1, text: 'Buy milk', pinned: false });

    const unpinned = await client.get('/api/notes', {
      query: { pinned: false },
    });
    expect(await readJson(unpinned, z.array(Note))).toEqual([note]);
  });

  it('refuses notes over the configured length', async () => {
    await using running = await start();

    const response = await testClient(running).post('/api/notes', {
      text: 'This note is far too long',
    });

    expect(response.status).toBe(400);
  });
});
```

```sh
pnpm test
```

`readJson()` validates a response with a schema, so a test fails on an
unexpected shape instead of reading `undefined`.

## 7. Get ready for production

Add `provideObservability()`, for a health server, metrics and tracing:

```ts
import {
  defineApplication,
  provideConfig,
  provideObservability,
} from '@tessellation/core';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { provideDatabase } from '@tessellation/sqlite';

import { NotesConfig } from './config.ts';
import { noteRoutes } from './note-routes.ts';
import { notes } from './schema.ts';

export const app = defineApplication({
  name: 'notes',
  providers: [
    provideObservability(),
    provideConfig(NotesConfig),
    provideDatabase({ tables: [notes] }),
    provideRoutes(noteRoutes),
    provideHttp({ prefix: '/api' }),
  ],
});
```

- The health server listens on port 8081, or on a free port in
  `createTestApplication()`. `/livez` and `/readyz` are for
  Kubernetes probes; the readiness check runs `select 1` on the database.
  `/metrics` serves Prometheus metrics: request durations, query durations
  and process metrics.
- Each request and query is traced, and exported to an OTLP collector when one is
  configured.
- On `SIGTERM`, `/readyz` turns down, the application waits
  `application.shutdownDelay` for load balancers to notice, then drains
  in-flight requests and closes the database.

## Next

- [Development dashboard](../packages/http#development-dashboard): each request
  with its queries and logs, in the browser. `tessellation new` sets it up.
- [Design principles](design.md): why things are the way they are.
- [Cookbook](cookbook.md): pagination, totals, transactions, error mapping,
  per-request context, calling other services, caching, safe retries, uploads,
  live updates, jobs and tests.
- [Security](security.md): what is on by default, and what to configure
  before going to production.
- [Deployment](deployment.md): the image, configuration per environment,
  probes, graceful shutdown, migrations and running more than one instance.
- [Configuration reference](config-reference.md): every setting of every
  package, with its type and default.
- [`@tessellation/core`](../packages/core): dependency injection, config,
  lifecycle, logging, health, metrics, tracing, HTTP clients, topics,
  scheduled jobs and queues.
- [`@tessellation/http`](../packages/http): nested routes, middleware, auth,
  WebSockets, uploads, streaming and OpenAPI.
- [`@tessellation/orm`](../packages/orm): relations, queries and migrations.
- [`@tessellation/postgres`](../packages/postgres) in place of SQLite, with
  several instances. [Job queues](../packages/core#job-queues) work with both.
- [`@tessellation/oracle`](../packages/oracle) for Oracle Database.
- [`@tessellation/bullmq`](../packages/bullmq) for background jobs on Redis.
- [`@tessellation/mail`](../packages/mail) for email.
- [`@tessellation/accounts`](../packages/accounts) for users who sign up, sign in
  and reset their password.
- [`@tessellation/admin`](../packages/admin) for an admin site made from your tables.
- A [development dashboard](../packages/http#development-dashboard) of requests,
  queries, logs and jobs.
- [`@tessellation/storage`](../packages/storage) for files, locally or in S3.
- [`@tessellation/mcp`](../packages/mcp) to offer routes to language models as
  tools.
- [`apps/example`](../apps/example): a larger app with auth, PostgreSQL,
  WebSockets, a scheduled job, Docker and Kubernetes.
