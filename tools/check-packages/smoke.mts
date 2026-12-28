import { defineQueue, provideBullMQ } from '@tessellation/bullmq';
import {
  createApplication,
  inject,
  provideConfigValues,
} from '@tessellation/core';
import {
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
} from '@tessellation/http';
import { id, table, text } from '@tessellation/orm';
import { sql } from '@tessellation/postgres';
import { Database, provideDatabase, sql as sqlite } from '@tessellation/sqlite';

const notes = table('notes', { id: id(), body: text() });

const expected = process.argv[2] === 'uws' ? 'uws' : 'node';

class Greeter {
  greet(name: string): string {
    return `Hello, ${name}`;
  }
}

const tree = routes('/', (r) => [
  r.get('/hello/:name', {
    handler: ({ params }) => ({ message: inject(Greeter).greet(params.name) }),
  }),
]);

const app = createApplication({
  providers: [
    Greeter,
    provideConfigValues({
      http: { port: 0, host: '127.0.0.1', transport: 'auto' },
      logging: { level: 'error' },
    }),
    provideRoutes(tree),
    provideHttp(),
    provideDatabase({ path: ':memory:', tables: [notes], checkSchema: 'off' }),
  ],
});

await app.start();
try {
  const server = app.injector.get(HttpServer);
  if (server.transport !== expected) {
    throw new Error(
      `Expected the ${expected} transport, got ${server.transport}.`,
    );
  }

  const response = await fetch(`http://127.0.0.1:${server.port}/hello/world`);
  const body: unknown = await response.json();
  const message =
    typeof body === 'object' && body !== null && 'message' in body
      ? body.message
      : undefined;
  if (response.status !== 200 || message !== 'Hello, world') {
    throw new Error(
      `Unexpected response: ${response.status} ${JSON.stringify(body)}`,
    );
  }

  const Emails = defineQueue<{ to: string }>('emails');
  if (Emails.queueName !== 'emails' || provideBullMQ().length === 0) {
    throw new Error('@tessellation/bullmq did not define a queue.');
  }

  if (typeof sql`select ${1}` !== 'object') {
    throw new TypeError('sql`…` did not build a query.');
  }

  const answer = await app.injector
    .get(Database)
    .value(sqlite`select ${41} + 1`);
  if (answer !== 42) {
    throw new Error(`@tessellation/sqlite answered ${String(answer)}.`);
  }

  const db = app.injector.get(Database);
  await db.query(
    sqlite`create table notes (id integer not null primary key autoincrement, body text not null)`,
  );
  const note = await db.from(notes).insert({ body: 'hello' });
  if (note.id !== 1 || note.body !== 'hello') {
    throw new Error(`@tessellation/orm inserted ${JSON.stringify(note)}.`);
  }

  console.log(
    `${expected}: GET /hello/world → ${response.status} ${JSON.stringify(body)}`,
  );
} finally {
  await app.stop();
}
