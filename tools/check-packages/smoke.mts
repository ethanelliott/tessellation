/**
 * A tiny application written against the public API only. check-packages.mts
 * copies it into a project that installed the packed tarballs, type-checks it
 * against the published declarations and runs it once per HTTP transport.
 */
import {
  createApplication,
  inject,
  provideConfigValues,
} from '@tessellation/core';
import { defineQueue, provideBullMQ } from '@tessellation/bullmq';
import { HttpServer, provideHttp, routes } from '@tessellation/http';
import { sql } from '@tessellation/postgres';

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
  const body = (await response.json()) as { message?: string };
  if (response.status !== 200 || body.message !== 'Hello, world') {
    throw new Error(
      `Unexpected response: ${response.status} ${JSON.stringify(body)}`,
    );
  }

  // @tessellation/bullmq needs Redis to do much; check it loads, defines a
  // typed queue and builds its providers.
  const Emails = defineQueue<{ to: string }>('emails');
  if (Emails.queueName !== 'emails' || provideBullMQ().length === 0) {
    throw new Error('@tessellation/bullmq did not define a queue.');
  }

  // @tessellation/postgres needs a database to do much; check it loads and
  // builds a query.
  if (typeof sql`select ${1}` !== 'object') {
    throw new Error('sql`…` did not build a query.');
  }

  console.log(
    `${transport}: GET /hello/world → ${response.status} ${JSON.stringify(body)}`,
  );
} finally {
  await app.stop();
}
