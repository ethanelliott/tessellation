// Measures the engine alone, without sockets or a transport: requests are
// handed to it in memory and answered into a sink that discards them. It
// shows what the framework itself costs per request, with far less noise
// than a load test, so changes to the request path can be compared.
//
//   node engine.mjs                      # every scenario
//   ENGINE_ONLY=defaults ENGINE_SECONDS=5 node engine.mjs
import { createApplication, provideConfigValues } from '@tessellation/core';
import {
  HttpRequest,
  HttpServer,
  provideHttp,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

import { filler, user } from './servers/common.mjs';

const SECONDS = Number(process.env.ENGINE_SECONDS ?? 3);
const IN_FLIGHT = 64;

const User = z.object({
  id: z.string(),
  name: z.string(),
  roles: z.array(z.string()),
  active: z.boolean(),
});

const scenarios = {
  defaults: { validate: false, requestId: true, securityHeaders: true },
  bare: { validate: false, requestId: false, securityHeaders: false },
  validated: { validate: true, requestId: true, securityHeaders: true },
  middleware: {
    validate: false,
    requestId: true,
    securityHeaders: true,
    middleware: true,
  },
};

const HEADERS = {
  host: 'localhost:3999',
  'user-agent': 'autocannon',
  accept: '*/*',
  connection: 'keep-alive',
};

class BenchRequest extends HttpRequest {
  method = 'GET';
  path = '/users/42';
  query = '';
  headers = HEADERS;
  remoteAddress = '127.0.0.1';
  body() {
    return Promise.resolve(new Uint8Array(0));
  }
}

class BenchSink {
  aborted = false;
  constructor(done) {
    this.done = done;
  }
  onAbort() {
    // Nothing disconnects in memory.
  }
  send(status) {
    if (status !== 200) throw new Error(`Unexpected status ${status}`);
    this.done();
  }
}

async function run(name, options) {
  const tree = routes('/', (r) => [
    ...filler.map((path) => r.get(path, { handler: () => null })),
    options.validate
      ? r.get('/users/:id', {
          params: z.object({ id: z.string() }),
          response: User,
          handler: ({ params }) => user(params.id),
        })
      : r.get('/users/:id', { handler: ({ params }) => user(params.id) }),
  ]);
  const passThrough = (_context, next) => next();
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: {
          transport: 'none',
          docs: { enabled: false },
          requestId: { enabled: options.requestId },
          securityHeaders: { enabled: options.securityHeaders },
        },
        logging: { level: 'warn' },
      }),
      provideHttp({
        routes: [tree],
        middleware: options.middleware ? [passThrough, passThrough] : [],
      }),
    ],
  });
  await app.start();
  const engine = app.injector.get(HttpServer).engine;

  let completed = 0;
  const measure = (seconds) =>
    new Promise((resolve) => {
      const deadline = performance.now() + seconds * 1000;
      let open = 0;
      const start = () => {
        if (performance.now() >= deadline) {
          if (open === 0) resolve();
          return;
        }
        open += 1;
        engine.handle(new BenchRequest(), new BenchSink(finish));
      };
      const finish = () => {
        open -= 1;
        completed += 1;
        start();
      };
      for (let i = 0; i < IN_FLIGHT; i += 1) start();
    });

  await measure(1); // warm-up
  completed = 0;
  const started = performance.now();
  await measure(SECONDS);
  const rate = completed / ((performance.now() - started) / 1000);
  await app.stop();
  console.log(
    `${name.padEnd(12)} ${Math.round(rate).toLocaleString('en-US').padStart(10)} requests/s`,
  );
  return rate;
}

const only = process.env.ENGINE_ONLY?.split(',');
for (const [name, options] of Object.entries(scenarios)) {
  if (only === undefined || only.includes(name)) {
    await run(name, options);
  }
}
