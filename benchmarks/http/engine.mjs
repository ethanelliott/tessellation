import { createApplication, provideConfigValues } from '@tessellation/core';
import {
  HttpRequest,
  HttpServer,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

import { filler, user } from './servers/common.mjs';

const SECONDS = Number(process.env.ENGINE_SECONDS ?? 3);
const WARMUP = Number(process.env.ENGINE_WARMUP ?? 1);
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
  async: {
    validate: false,
    requestId: true,
    securityHeaders: true,
    async: true,
  },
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
  queryString = '';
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
    return undefined;
  }
  send({ status }) {
    if (status !== 200) {
      throw new Error(`Unexpected status ${status}`);
    }
    queueMicrotask(this.done);
  }
}

async function run(name, options) {
  const app = await startApp(options);
  const engine = app.injector.get(HttpServer).engine;

  await measure(engine, WARMUP);
  const started = performance.now();
  const completed = await measure(engine, SECONDS);
  const rate = completed / ((performance.now() - started) / 1000);
  await app.stop();
  console.log(
    `${name.padEnd(12)} ${Math.round(rate).toLocaleString('en-US').padStart(10)} requests/s`,
  );
  return rate;
}

async function startApp(options) {
  const tree = routes('/', (r) => [
    ...filler.map((path) => r.get(path, { handler: () => null })),
    userRoute(r, options),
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
      provideRoutes(tree),
      provideHttp(),
      ...(options.middleware
        ? [provideHttpMiddleware(passThrough, passThrough)]
        : []),
    ],
  });
  await app.start();
  return app;
}

function userRoute(r, options) {
  if (options.validate) {
    return r.get('/users/:id', {
      params: z.object({ id: z.string() }),
      response: User,
      handler: ({ params }) => user(params.id),
    });
  }
  return r.get('/users/:id', {
    handler: options.async
      ? async ({ params }) => {
          await null;
          return user(params.id);
        }
      : ({ params }) => user(params.id),
  });
}

function measure(engine, seconds) {
  return new Promise((resolve) => {
    const deadline = performance.now() + seconds * 1000;
    let open = 0;
    let completed = 0;
    const start = () => {
      if (performance.now() >= deadline) {
        if (open === 0) {
          resolve(completed);
        }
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
    for (let i = 0; i < IN_FLIGHT; i += 1) {
      start();
    }
  });
}

const only = process.env.ENGINE_ONLY?.split(',');
for (const [name, options] of Object.entries(scenarios)) {
  if (only === undefined || only.includes(name)) {
    await run(name, options);
  }
}
