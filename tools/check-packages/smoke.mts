import { defineQueue, provideBullMQ } from '@tessellation/bullmq';
import {
  createApplication,
  inject,
  provideConfigValues,
} from '@tessellation/core';
import { HttpServer, provideHttp, routes } from '@tessellation/http';
import { sql } from '@tessellation/postgres';
import { Database, provideDatabase, sql as sqlite } from '@tessellation/sqlite';

const transport = process.argv[2] === 'uws' ? 'uws' : 'node';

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
      http: { port: 0, host: '127.0.0.1', transport },
      logging: { level: 'warn' },
    }),
    provideHttp({ routes: [tree] }),
    provideDatabase({ path: ':memory:' }),
  ],
});

await app.start();
try {
  const server = app.injector.get(HttpServer);
  if (server.transport !== transport) {
    throw new Error(
      `Expected the ${transport} transport, got ${server.transport}.`,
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

  console.log(
    `${transport}: GET /hello/world → ${response.status} ${JSON.stringify(body)}`,
  );
} finally {
  await app.stop();
}
