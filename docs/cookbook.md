# Cookbook

Short recipes for things most applications need. Each one assumes an app set
up as in [getting started](getting-started.md), with SQLite; swap
`@tessellation/sqlite` for `@tessellation/postgres` or `@tessellation/oracle` and
the code stays the same.

- [Paginate a list](#paginate-a-list)
- [Filter and search](#filter-and-search)
- [Report totals](#report-totals)
- [Change several tables at once](#change-several-tables-at-once)
- [Do slow work after the reply](#do-slow-work-after-the-reply)
- [Run a process that takes days](#run-a-process-that-takes-days)
- [Turn domain errors into HTTP errors](#turn-domain-errors-into-http-errors)
- [Keep edits from overwriting each other](#keep-edits-from-overwriting-each-other)
- [Keep the data of customers apart](#keep-the-data-of-customers-apart)
- [Call another service](#call-another-service)
- [Call your API with types](#call-your-api-with-types)
- [Answer in the user's language](#answer-in-the-users-language)
- [Let a language model use your API](#let-a-language-model-use-your-api)
- [Turn on debug logs without a restart](#turn-on-debug-logs-without-a-restart)
- [Release a feature step by step](#release-a-feature-step-by-step)
- [Cache slow lookups](#cache-slow-lookups)
- [Make retried writes safe](#make-retried-writes-safe)
- [Accept a file upload](#accept-a-file-upload)
- [Push live updates](#push-live-updates)
- [Combine live values with RxJS](#combine-live-values-with-rxjs)
- [Run a job once across replicas](#run-a-job-once-across-replicas)
- [Add your own settings](#add-your-own-settings)
- [Test against a real database](#test-against-a-real-database)

## Paginate a list

`page()` pages by keyset: each page carries a cursor for the next one, so
pages stay stable while rows are added, and deep pages are as fast as the
first:

```ts
const Page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  after: z.string().optional(),
});

r.get('/', {
  query: Page,
  response: z.object({ items: z.array(Note), next: z.string().optional() }),
  handler: ({ query }) =>
    inject(Database)
      .from(notes)
      .page({ orderBy: { id: 'desc' }, ...query }),
});
```

Rows are sorted by `orderBy`, then by the primary key, so any column works,
such as a `createdAt` timestamp. The client passes
`next` back as `after` until there is none. A cursor that was changed, or made
for another order, is answered with a 400.

For numbered pages, `find()` takes `limit` and `offset`, and `count()` gives
the total.

## Filter and search

`optional()` makes a condition of a query parameter only when it is given:

```ts
import { gte, includes, optional } from '@tessellation/orm';

const Filters = z.object({
  q: z.string().min(1).optional(),
  minServings: z.coerce.number().int().optional(),
});

handler: ({ query }) =>
  inject(Database)
    .from(recipes)
    .find({
      where: {
        name: optional(query.q, includes),
        servings: optional(query.minServings, gte),
      },
      orderBy: { name: 'asc' },
    }),
```

Without `optional()`, a value that is `undefined` throws, so that a filter that
went missing by mistake doesn't show every row. Values are always sent as
parameters, and `includes()` takes them literally: a `q` of `50%` finds that text.
`or`, `and` and `not` combine conditions; see [queries](../packages/orm#queries).

## Report totals

`aggregate()` counts and sums in the database, per group when asked, and
types the results:

```ts
import { count, sum } from '@tessellation/orm';

const perProject = await inject(Database)
  .from(tasks)
  .aggregate({
    where: { done: false },
    groupBy: ['projectId'],
    select: { open: count(), estimate: sum('estimate') },
    orderBy: { open: 'desc' },
  });
// [{ projectId: 7, open: 12, estimate: 30 }, ...]
```

`increment()` adds to a counter in the database, so two requests at once both
count: `await db.from(posts).increment({ id }, { views: 1 })`.

## Change several tables at once

Every query inside `transaction()` runs in it, whichever service makes it:

```ts
class Orders {
  private readonly db = inject(Database);
  private readonly stock = inject(Stock);

  place(order: NewOrder): Promise<Order> {
    return this.db.transaction(async () => {
      await this.stock.reserve(order.items);
      return this.db.from(orders).insert(order);
    });
  }
}
```

If anything throws, both changes are rolled back. A nested `transaction()`
is a savepoint.

## Do slow work after the reply

Add a job in the transaction that makes it necessary. A worker, here or on
another instance, runs it, and tries again when it fails:

```ts
export const Receipts = defineQueue<{ orderId: string }>('receipts');

r.post('/orders', {
  body: NewOrder,
  response: { 201: Order },
  handler: ({ body }) =>
    inject(Database).transaction(async () => {
      const order = await inject(Orders).create(body);
      await inject(Receipts).add({ orderId: order.id });
      return order;
    }),
});

provideWorker({
  queue: Receipts,
  run: ({ data }) => inject(Mailer).sendReceipt(data.orderId),
});
```

`defineQueue()` and `provideWorker()` come from `@tessellation/core`, and the
`provideQueues()` they need from `@tessellation/postgres`,
`@tessellation/sqlite` or `@tessellation/oracle`. `@tessellation/bullmq` has the
first two for Redis, without the transaction.

## Run a process that takes days

A worker's `step()`, `sleep()` and `waitFor()` record how far a job is, so it
survives restarts and does not hold a worker while it waits:

```ts
export const Approved = defineJobEvent<{ by: string }>('approved');

provideWorker({
  queue: Expenses,
  run: async ({ data, step, waitFor }) => {
    await step('ask', () => inject(Mailer).send(approvalRequest(data)));
    const approval = await waitFor(Approved, { timeout: '3d' });
    await step('finish', () =>
      approval === undefined
        ? inject(Reports).expire(data.id)
        : inject(Reports).pay(data.id, approval.by),
    );
  },
});

r.post('/expenses/:id/approve', {
  middleware: [requireRoles('manager')],
  handler: async ({ params }) => {
    const by = principal().id;
    if (!(await inject(Expenses).emit({ key: params.id }, Approved, { by }))) {
      throw notFound('Nobody is waiting for this approval.');
    }
  },
});
```

See [jobs that take days](../packages/core#jobs-that-take-days).

## Turn domain errors into HTTP errors

Services throw errors that mean something in the domain. A mapper turns them
into responses in one place, instead of every handler catching them:

```ts
export class OutOfStock extends Error {
  readonly sku: string;

  constructor(sku: string) {
    super(`${sku} is out of stock.`);
    this.sku = sku;
  }
}

provideErrorMappers(
  mapError(OutOfStock, (error) =>
    conflict(error.message, {
      code: 'out_of_stock',
      details: { sku: error.sku },
    }),
  ),
);
```

```json
{
  "status": 409,
  "code": "out_of_stock",
  "detail": "abc-1 is out of stock.",
  "sku": "abc-1"
}
```

Errors no mapper knows answer 500, and are logged with their stack. In
development, `http.errors.stack: true` puts the stack in the response too.

## Keep edits from overwriting each other

Give the table a `version()` column, send it with the row, and have clients
send it back. An edit of a row that someone else has changed since is refused with
a 409:

```ts
r.patch('/pages/:id', {
  params: paramsSchema(pages, ['id']),
  body: z.object({ version: z.int(), body: z.string() }),
  handler: ({ params, body: { version, ...changes } }) =>
    inject(Database)
      .from(pages)
      .updateUnchanged({ id: params.id, version }, changes),
});
```

## Keep the data of customers apart

Mark the column that says whose a row is, and every query of the table is kept
to the current tenant:

```ts
export const projects = table(
  'projects',
  { id: id(), tenantId: text().scopedTo(tenantScope), slug: text() },
  { indexes: (c) => [unique(c.tenantId, c.slug)] },
);
```

`tenancy()` says which tenant a request is for. Check there that the client may
act for it:

```ts
const tenant = tenancy(({ request }) =>
  inject(Memberships).tenantOf(principal().id, request.header('x-tenant')),
);

routes('/projects', { middleware: [authenticated(), tenant] }, (r) => [
  r.get('/', { handler: () => inject(Database).from(projects).find() }),
]);
```

Code that forgets the tenant throws instead of reading everyone's rows. In a
job, put the tenant's id in the data, and run the work in `withTenant(id, fn)`.
Put `currentTenant()` in queries written with `sql`, and in the keys of caches.
`cached()` keeps tenants apart itself; list it after `tenancy()`.
See [rows in scope](../packages/orm#rows-in-scope).

## Call another service

Define the client once; options can be overridden per environment in
`httpClients.<name>`:

```ts
export const Billing = defineHttpClient('billing');

provideHttpClient(Billing, {
  baseUrl: 'https://billing.internal/v1',
  timeout: '3s',
  circuitBreaker: { failures: 5, resetAfter: '30s' },
});

const Invoice = z.object({ id: z.string(), total: z.number() });

const invoice = await inject(Billing).get(`/invoices/${id}`, {
  schema: Invoice,
});
```

The call is traced, retried with backoff on network errors and 5xx (for safe
methods), and checked against the schema. In tests, answer for the service
with `FETCH`:

```ts
await using running = await createTestApplication({
  ...app,
  providers: [
    ...app.providers,
    provide(FETCH, {
      useValue: async () => Response.json({ id: 'inv-1', total: 42 }),
    }),
  ],
});
```

## Call your API with types

A frontend, a CLI or another service in the same repository can call the API
with paths, parameters, bodies and results typed from the routes themselves.
Import the route tree with `import type`, so no server code is bundled:

```ts
import { createClient } from '@tessellation/http/client';
import type { noteRoutes } from '../src/note-routes.ts';

const api = createClient<typeof noteRoutes>('https://notes.example.com/api');

const note = await api.post('/notes', { body: { text: 'Buy milk' } });
const all = await api.get('/notes');
```

A status other than 2xx throws an `HttpClientError` with the problem details
as `body`. In tests, `createClient(url, { fetch: testFetch(app) })` sends the
calls through the application in memory.

## Answer in the user's language

Define the text with its translations, and let `localized()` choose per request:

```ts
export const shop = defineMessages({
  locale: 'en',
  messages: { shipped: 'Your order ships on {day, date, long}.' },
  translations: {
    fr: { shipped: 'Votre commande part le {day, date, long}.' },
  },
});

provideHttpMiddleware(localized({ locales: shop.locales }));

r.get('/:id/status', { handler: () => ({ text: shop.t('shipped', { day }) }) });
```

Outside a request, such as in a queue handler, use
`withLocale(user.locale, () => ...)`. See
[translations](../packages/core#translations).

## Let a language model use your API

Mark the routes to offer with `tool: true`, and serve them over the Model
Context Protocol:

```ts
r.get('/', { tool: true, summary: 'Search the notes', query: Search, handler });

providers: [provideMcp({ middleware: [authenticated()] })];
```

A call goes through the route's own auth, validation and rate limits, with the
credentials the client sent. See
[`@tessellation/mcp`](../packages/mcp).

## Turn on debug logs without a restart

Add `provideConfigReload()`, and edit the config file or the mounted volume it is
in. The loggers follow within 10 seconds:

```yaml
logging:
  level: info
  levels:
    orders: debug
```

See [changes without a restart](../packages/core#changes-without-a-restart) to make
your own settings follow too.

## Release a feature step by step

Put it behind a flag that is off, and raise its share in the config file:

```ts
export const flags = defineFlags({ fastSearch: false });

providers: [provideFlags(flags), provideConfigReload()];

r.get('/search', {
  handler: ({ query }) =>
    flags.isOn('fastSearch') ? searchFast(query) : search(query),
});
```

```yaml
flags:
  fastSearch: 10%
```

Users who have it keep it as the share grows. See
[feature flags](../packages/core#feature-flags).

## Cache slow lookups

Add `provideCache()` to the providers, then wrap the slow call in
`getOrSet()`. Concurrent requests for a key that is not cached yet share one
load:

```ts
const invoice = await inject(Cache).getOrSet(
  `invoice:${id}`,
  () => inject(Billing).get(`/invoices/${id}`, { schema: Invoice }),
  { ttl: '1m' },
);
```

Delete the key when the data changes: ``await inject(Cache).delete(`invoice:${id}`)``.
To clear many keys at once, store them with `tags` and call `deleteByTag()`. Add
`staleFor: '10m'` to answer with the old value while a new one loads.
Entries live in memory, per instance. With `provideRedis()` from
`@tessellation/redis` and `cache.backend: redis`, every instance shares them.
A cache backend that is down reads as a miss, so requests still load.

## Make retried writes safe

A client whose `POST /payments` timed out cannot tell whether the payment
went through. With `idempotent()`, it retries with the same `Idempotency-Key`
header and gets the first response back, instead of paying twice:

```ts
r.post('/payments', {
  middleware: [idempotent({ required: true, ttl: '24h' })],
  body: NewPayment,
  handler: ({ body }) => inject(Payments).charge(body),
});
```

A retry that arrives while the first request still runs gets 409. Keys are
kept per instance; with more than one, provide `IDEMPOTENCY_STORE` with
`RedisIdempotencyStore` from `@tessellation/redis`.

## Accept a file upload

For small files, a multipart form with a schema reads the file into memory:

```ts
r.post('/avatar', {
  accepts: ['multipart'],
  body: z.object({ image: z.file().mime(['image/png']).max(2_000_000) }),
  handler: async ({ body }) => {
    await inject(Avatars).save(await body.image.bytes());
    return noContent();
  },
});
```

For large files, `upload()` streams the body to disk without buffering it:

```ts
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

r.put('/files/:name', {
  params: z.object({ name: z.string().regex(/^[\w.-]+$/) }),
  body: upload({ limit: '1gb', types: ['application/pdf'] }),
  handler: async ({ params, body, signal }) => {
    await pipeline(body, createWriteStream(`/data/${params.name}`), { signal });
    return noContent();
  },
});
```

Validate file names as above before using them in a path.

With more than one server, keep files in
[`@tessellation/storage`](../packages/storage) instead, which takes the same
body: `await inject(Storage).put(params.name, body)`. Send them back with
`storedFile(inject(Storage), params.name)`.

## Push live updates

Publish changes to a topic, and stream them to browsers with server-sent
events:

```ts
export const OrderUpdates = defineTopic<Order, string>('order-updates', {
  key: (order) => order.customerId,
});

inject(OrderUpdates).publish(order);

r.get('/orders/events', {
  middleware: [authenticated()],
  handler: () =>
    sse((events) =>
      events.subscribe(inject(OrderUpdates), {
        event: 'order',
        key: principal().id,
      }),
    ),
});
```

The subscription ends when the client disconnects. With more than one
replica, set `topics.backend: redis` or `postgres` so a change published on one
reaches clients connected to the others.

## Combine live values with RxJS

When live values depend on each other, or change more often than anyone can read,
[RxJS](https://rxjs.dev) saves you the timers and the bookkeeping. Let one pipeline
read from topics and publish into another topic, and let clients subscribe to that
one:

```ts
import {
  auditTime,
  combineLatest,
  fromEvent,
  map,
  Observable,
  of,
  takeUntil,
} from 'rxjs';

const fromTopic = <T>(topic: TopicSource<T, never>) =>
  new Observable<T>((subscriber) =>
    topic.subscribe((value) => subscriber.next(value)),
  );

const whenAborted = (signal: AbortSignal) =>
  signal.aborted ? of(signal) : fromEvent(signal, 'abort');

export const Prices = defineTopic<number>('prices', { replay: true });
export const Rates = defineTopic<number>('rates', { replay: true });
export const Quotes = defineTopic<{ total: number }>('quotes', {
  replay: true,
});

export const provideQuotes = () => [
  provideLocks(),
  provideLeaderTask({
    name: 'quotes',
    retry: '1s',
    run: ({ signal }) => {
      const quotes = inject(Quotes);
      return combineLatest([
        fromTopic(inject(Prices)),
        fromTopic(inject(Rates)),
      ])
        .pipe(
          auditTime(250),
          map(([price, rate]) => ({ total: price * rate })),
          takeUntil(whenAborted(signal)),
        )
        .forEach((quote) => {
          quotes.publish(quote);
        });
    },
  }),
];

r.get('/quotes/events', {
  handler: () =>
    sse((events) => events.subscribe(inject(Quotes), { event: 'quote' })),
});
```

- **One pipeline for all clients** makes and encodes each value once.
- **`provideLeaderTask()`** runs it on one replica, so that each value is published
  once. When an operator throws, it logs the error and starts the pipeline again.
  With more than one replica or process, `topics.backend` and `locks.backend` both
  need a shared backend, such as `redis` or `postgres`.
- **End it with `forEach()`**, not `subscribe()`. An error that `subscribe()` has no
  handler for shuts the application down.
- **Call `inject()` before the pipeline**, and leave `principal()` out of it.
  Operators run wherever a value is published, which may be another user's request.
  Choose what a client may see with the `filter` of `events.subscribe()`.

Handlers that answer once are simpler with `async` and `await`. Don't send files or
many rows through an Observable: it doesn't wait for a slow client, so all of them
end up in memory. [Stream them](../packages/http#streaming-and-server-sent-events)
from an async iterable instead. This is RxJS 7; the beta of version 9 has no
`.pipe()`.

## Run a job once across replicas

Scheduled jobs run in every instance. `exclusive: true` with a job lock runs
each occurrence once:

```ts
provideJob({
  name: 'expire-invites',
  schedule: { cron: '*/15 * * * *' },
  exclusive: true,
  timeout: '5m',
  run: ({ signal }) => inject(Invites).expire({ signal }),
}),
provideJobLock(),
```

`provideJobLock()` from `@tessellation/postgres` or `@tessellation/oracle`
takes the lock in the database. `inject(Jobs).trigger('expire-invites')` runs it
now, such as from an admin route.

## Add your own settings

Define a section with defaults and validation, and inject it:

```ts
export const SignupConfig = defineConfig('signup', {
  enabled: settings.boolean().default(true),
  allowedDomains: settings.list(settings.string()).default([]),
  inviteTtl: settings.duration().default('7d'),
});

providers: [provideConfig(SignupConfig)];

const { allowedDomains, inviteTtl } = inject(SignupConfig);
```

```yaml
signup:
  allowedDomains: [example.com]
  inviteTtl: 72h
```

Durations come as milliseconds and sizes as bytes. An invalid value stops the
app at start, naming the file and the setting.

## Test against a real database

`createTestApplication()` reads no config files, so each test says what it
needs. SQLite in memory gives every test its own empty database, with the
migrations applied:

```ts
function start(): Promise<TestApplication> {
  return createTestApplication({
    ...app,
    config: {
      sqlite: { path: ':memory:', migrations: 'migrations' },
      signup: { allowedDomains: ['example.com'] },
    },
  });
}

it('refuses other domains', async () => {
  await using running = await start();

  const response = await testClient(running).post('/api/signup', {
    email: 'ada@elsewhere.org',
  });

  expect(response.status).toBe(400);
});
```

`await using` stops the application, and closes the database, when the test
ends.

For PostgreSQL, `testDatabase()` starts an empty database inside the test
process. Install `@electric-sql/pglite` and `@electric-sql/pglite-socket` for
it. It takes a second or more to start, so share one between the tests of a
file:

```ts
import {
  type TestDatabase,
  testDatabase,
} from '@tessellation/postgres/testing';

let database: TestDatabase;
beforeAll(async () => {
  database = await testDatabase();
}, 60_000);
afterAll(() => database[Symbol.asyncDispose]());

function start(): Promise<TestApplication> {
  return createTestApplication({
    ...app,
    config: { postgres: { ...database.settings, migrations: 'migrations' } },
  });
}
```

For Oracle, make a [user for the tests](../packages/oracle#testing).

To share one migrated database between tests, open a `testTransaction()`
before each test and roll it back after, so nothing a test writes outlives it.
`factory()` from `@tessellation/orm` makes the rows:

```ts
const people = factory(users, (n) => ({
  email: `user${n}@example.com`,
  name: `User ${n}`,
}));

let test: TestTransaction;
beforeEach(async () => {
  test = await db.testTransaction();
});
afterEach(() => test.rollback());

it('lists people', async () => {
  await people.createMany(db, 3);
  expect(await db.from(users).count()).toBe(3);
});
```
