# What is Tessellation?

Tessellation is a framework for building Node.js applications in TypeScript. It
has what most applications end up needing (configuration, routes, a database,
sign-in, background jobs, logs and metrics) as packages that are made to work
together.

```ts
import {
  bootstrapApplication,
  defineApplication,
  inject,
} from '@tessellation/core';
import { provideHttp, provideRoutes, routes } from '@tessellation/http';

class Greeter {
  greet(name: string) {
    return { message: `Hello, ${name}!` };
  }
}

const greetings = routes('/hello', (r) => [
  r.get('/:name', {
    handler: ({ params }) => inject(Greeter).greet(params.name),
  }),
]);

const app = defineApplication({
  name: 'greeter',
  providers: [provideRoutes(greetings), provideHttp()],
});

await bootstrapApplication(app);
```

## How it works

- **An application is a list of providers.** Each feature is a function such as
  `provideHttp()` that returns them. Listing it turns the feature on, with its
  settings, health checks, metrics and clean shutdown.
- **Services are plain classes.** `inject()` creates one on first use and gives
  it what it needs. There are no decorators and no modules to declare. See
  [dependency injection](../packages/core#dependency-injection).
- **Types come from what you already wrote.** A route's schemas type its
  handler, its OpenAPI document and its [client](../packages/http#typed-client).
  A table's definition types its rows and queries,
  [generates its migrations](../packages/orm#migrations) and makes the
  [schemas of the routes](../packages/orm#schemas-for-routes) that use it.
- **There is no build step.** Node.js runs the TypeScript files as they are.

[Design principles](design.md) says why.

## What it runs on

It needs Node.js 26 or later and a database if you store anything:
[PostgreSQL](../packages/postgres), [SQLite](../packages/sqlite) or
[Oracle Database](../packages/oracle). [Job queues](../packages/core#job-queues)
run in that database too, so background work needs no other service. Add
[Redis](../packages/redis) when several instances should share caches, sessions
and rate limits.

The core, HTTP, ORM, PostgreSQL and SQLite packages also run on Bun 1.5 or later,
and CI runs their tests on it. HTTP then uses `Bun.serve`, since Bun can't load
uWebSockets.js, and there are no heap profiles. The other packages and the
`tessellation` command are tested on Node.js alone.

## When something else fits better

- **You need an older Node.js version**, or Deno or an edge runtime.
- **You want a front-end framework.** Tessellation
  [serves web apps built with Vite](../packages/http#web-apps-with-vite) and
  renders [HTML on the server](../packages/http#server-rendered-html), but it does
  not render React or Vue components on the server.
- **You use MySQL, MongoDB or GraphQL.** There are no packages for them.

## Where to go next

[Getting started](getting-started.md) builds a small API step by step, from the
first route to tests. If you already have a database,
[adopt it](existing-database.md). The [cookbook](cookbook.md) has recipes for common tasks,
and the [security](security.md) and [deployment](deployment.md) guides cover going
to production.
