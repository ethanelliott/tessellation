# @tessellation/http

Typed nested routes, Standard Schema validation, request-scoped dependency
injection, OpenAPI 3.1 and Swagger UI, on uWebSockets.js or `node:http`. Needs
Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http
```

```ts
import {
  bootstrapApplication,
  inject,
  provideObservability,
} from '@tessellation/core';
import {
  notFound,
  provideHttp,
  provideRoutes,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

const User = z.object({ id: z.uuid(), name: z.string() }).meta({ id: 'User' });

export const userRoutes = routes('/users', { tags: ['users'] }, (r) => [
  r.get('/', {
    query: z.object({ page: z.coerce.number().int().default(1) }),
    response: z.array(User),
    handler: ({ query }) => inject(UserService).list(query.page),
  }),
  r.post('/', {
    body: z.object({ name: z.string().min(1) }),
    response: { 201: User },
    handler: ({ body }) => inject(UserService).create(body),
  }),
  r.group('/:userId', { params: z.object({ userId: z.uuid() }) }, (r) => [
    r.get('/', {
      response: User,
      handler: async ({ params }) => {
        const user = await inject(UserService).find(params.userId);
        if (user === undefined) throw notFound();
        return user;
      },
    }),
  ]),
]);

await bootstrapApplication({
  providers: [
    provideObservability(),
    provideRoutes(userRoutes),
    provideHttp({ prefix: '/api' }),
  ],
});
```

## Routes

Routes are defined in trees, with their schemas and handlers:

```ts
export const taskRoutes = routes('/tasks', { tags: ['tasks'] }, (r) => [
  r.get('/:id', {
    params: z.object({ id: z.uuid() }),
    response: Task,
    handler: ({ params }) => inject(TaskStore).get(params.id),
  }),
  r.post('/', {
    body: NewTask,
    response: { 201: Task },
    handler: ({ body }) => inject(TaskStore).add(body),
  }),
]);

providers: [provideRoutes(taskRoutes), provideHttp({ prefix: '/api' })];
```

- `routes(path, [options], (r) => [...])` defines a tree, usually one per
  file. `r.group()` nests inside it and inherits its params and settings. To
  place a tree from another file, list it among the routes:
  `(r) => [r.get(...), taskRoutes]`.
- `provideRoutes(...trees)` serves trees, from any module, so a feature can
  bring its own routes. `provideHttp()` serves every tree provided, under its
  `prefix`.
- Path params are typed from the path (`/:id`, `/*rest`) or a `params` schema.
  A group's params, middleware, providers and tags apply to its children. A
  `params` schema has the parameters of its own path only. Repeating one of a
  group around it fails on start.
- `routes('/tasks', { parentParams: ['projectId'] }, ...)` defines a tree that
  needs params from the group it is placed in. They are typed in its
  handlers; placing it elsewhere is a type error and fails on start.
- `query`, `body` and `params` schemas validate the request; problems are
  reported in one 400 response.
- Handlers run in the injection context. Return a value, a string, bytes, or a
  `Reply` from `created()`, `noContent()`, `redirect()`, `reply()`, `stream()` or
  `sse()`.
- A handler that returns a value rather than a promise is answered at once,
  the fastest path. To read the request after that, in a timer or work left
  running, take `request` from the handler's context before it returns.
- A value that JSON has no form for, such as a `Map` or a `Response`, is a 500 that
  says what to return instead. Pass on another service's answer with
  [`forward()`](#reverse-proxy).
- `http.checkResponses: true` answers 500 when what a handler returns doesn't fit
  its `response` schema, or has such a value anywhere inside, and logs which field is
  wrong. TypeScript finds most of these first, but not what comes from an `any` or an
  untyped query. It takes time for each response, so turn it on in development. In
  `createTestApplication()` it is on.
- `name` names a route; `urlFor(name, params, query?)` builds its path with
  the server's prefix and encoded params, such as
  `created(project, urlFor('project', { projectId: project.id }))`. A name is
  also the route's OpenAPI `operationId` unless one is set.
- `publicUrl(path)` puts `http.publicUrl` before a path, for a link in a mail.
- With a `response` schema, only declared properties are sent, and the
  handler may only return the statuses it declares. A single schema is the
  200 response. With `{ 201: Item, 409: Problem }` a plain value is an `Item` sent
  with 201, the only 2xx status there is, and `reply(409, problem)` is allowed too.
  `noContent()` and `redirect()` always are.
- A route that declares no 2xx response may return `undefined`, which is sent as
  204, such as after a delete. One that does can't: throw `notFound()`, or read the
  row with [`get()`](../orm#one-row), which does that for you.
  What a transform returns is sent whole, since its schema doesn't say what
  that is: use `transform(…).pipe(Item)` to declare it.

### Slow routes

A handler that takes longer than `http.requestTimeout`, `30s` by default, is answered
with a 503, and the `signal` of its request aborts. Give a route that waits for
something slow a `requestTimeout` of its own, so that the others stay short. On a
group it applies to every route inside:

```ts
r.group('/assistant', { requestTimeout: '6m' }, (r) => [
  r.post('/summary', {
    body: Summary,
    handler: ({ body, signal }) => inject(Assistant).summary(body, { signal }),
  }),
]);
```

- It has to be longer than the `timeout` of what the handler waits for, such as an
  HTTP client or `forward()`.
- Middleware counts too, and so does the time that the body takes to arrive. A
  streamed answer doesn't: the limit is for its start.
- Routes that stream an `upload()` have no limit, unless they set one themselves.
- `0` is no limit.

The `signal` also aborts when the client leaves. To end everything that a handler
waits for by then, without passing the signal along, use `interruptible()`:

```ts
r.get('/reports/yearly', {
  handler: ({ signal }) =>
    interruptible(signal, () => inject(Reports).yearly()),
});
```

A request that ends this way isn't logged as an error, and counts as a 499 when the
client had left. [Interrupting work](../core/README.md#interrupting-work) says what
follows the signal.

### Calls from other sites

`http.cors` says which other sites' pages may call the application. Give routes that
need something else a `cors` of their own, or `false` for none. On a group it applies
to every route inside:

```ts
routes('/oauth', { cors: { origins: ['*'] } }, (r) => [...]);
routes(
  '/settings',
  { cors: { origins: ['https://*.example.com'], credentials: true } },
  (r) => [...],
);
routes('/account', { cors: false }, (r) => [...]);
```

- It has the settings of `http.cors` and replaces it as a whole: a setting that you
  leave out has its default, not what `http.cors` says.
- Preflight requests for these paths are answered by it, so no route or middleware
  has to. Where the versions of a route differ, the strictest one answers, since a
  preflight doesn't say which version is asked for.
- WebSockets don't follow it: `http.websocket.origins` is for them.
- The `HTTP security settings` line lists each `cors` in `corsOfRoutes`.

## Errors

Every error is answered with RFC 9457 problem details:

```ts
throw notFound(`No order ${id}.`, { code: 'order_not_found' });
```

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "code": "order_not_found",
  "detail": "No order 42.",
  "instance": "/orders/42",
  "requestId": "0b5c9f5e-1c1e-4d2b-9f7e-2a8d3c4b5a6f"
}
```

`badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`, `unprocessable`
and `tooManyRequests` cover the common statuses; `new HttpError(status, message,
options)` covers the rest. Options add a `code`, a problem `type`, extra
`details` members, response `headers` and a `cause`.

Errors that are not `HttpError`s become a 500, unless a mapper converts them:

```ts
provideErrorMappers(
  mapError(OutOfStock, (error) =>
    conflict(error.message, { code: 'out_of_stock' }),
  ),
);
```

Some errors say themselves how to answer them, unless you map them otherwise: the
ORM's `RowNotFoundError` is a 404, `StaleRowError` a 409 and `CursorError` a 400.

`http.errors.exposeInternal: true` lists internal causes in responses, for
development. `http.errors.stack: true` also adds the stack of the error
thrown, one frame per entry, so a failing request shows where it failed
without a trip to the logs:

```json
{
  "type": "about:blank",
  "title": "Internal Server Error",
  "status": 500,
  "code": "internal_error",
  "detail": "Internal Server Error",
  "instance": "/api/projects",
  "causes": [
    {
      "name": "TypeError",
      "detail": "Cannot read properties of undefined (reading 'id')"
    }
  ],
  "stack": ["ProjectStore.create (src/projects/project-store.ts:41:22)", "..."]
}
```

Turn it on in the development config and off in production's: the server
logs a warning while either is on.

Middleware reads the error behind an error response from `reply.error`:

```ts
const response = await next();
if (response.error?.status === 503) {
  outages.increment();
}
```

## Middleware

```ts
const timing: Middleware = async (context, next) => {
  const started = performance.now();
  const response = await next();
  return response.header(
    'server-timing',
    `app;dur=${performance.now() - started}`,
  );
};

provideHttpMiddleware(timing); // every route, from any module
```

Middleware runs outermost first: [load shedding](#load-shedding), the global
[rate limit](#rate-limiting), `provideHttpMiddleware()` in provider order, groups,
then the route. `documentErrors()` lists the errors a middleware returns in OpenAPI;
it returns a documented copy and leaves the middleware you pass unchanged.

## Languages

`localized()` chooses the language of each request, for
[`t()`](../core#translations) and `currentLocale()`:

```ts
provideHttpMiddleware(
  localized({
    locales: shop.locales, // the first is for clients that suit none
    detect: ({ request }) => request.cookies['locale'],
  }),
);

r.get('/', { handler: () => ({ title: shop.t('welcome', { name }) }) });
```

What `detect` returns wins: a locale, or `{ locale, timeZone }`, such as from the
profile of the signed-in user (list `provideAuth()` first, to have one). Otherwise
the `accept-language` header decides. Responses have `content-language`, and
`cached()` keeps the languages apart. To write dates and numbers the British way,
list `en-GB` too; it needs no messages of its own.

## Feature flags

`requireFlag()` answers 404 while a [flag](../core#feature-flags) is off for the
signed-in user:

```ts
routes('/assistant', { middleware: [requireFlag(flags, 'assistant')] }, (r) => [
  r.post('/', { handler: ask }),
]);
```

## Tenants

`tenancy()` runs routes for the customer that a request is for, so that
[tables in scope](../orm#rows-in-scope) only show that customer's rows. It takes
a function that returns the id, or undefined for a 404:

```ts
const tenant = tenancy(async ({ request }) => {
  const name = subdomainOf(request, 'example.com'); // acme.example.com
  return name === undefined
    ? undefined
    : inject(Memberships).tenantOf(principal().id, name);
});

routes('/projects', { middleware: [authenticated(), tenant] }, (r) => [...]);
```

Check in it that the client is one of the tenant's users: a host or a header
says only what the client asks for. `currentTenant()` returns the id.

## Request-scoped providers

Providers on a route or group are created once per request and can inject
`HttpRequest`.

```ts
class CurrentUser {
  readonly id = verifyToken(inject(HttpRequest).header('authorization'));
}

routes('/me', { providers: [CurrentUser] }, (r) => [
  r.get('/', {
    handler: () => inject(UserService).find(inject(CurrentUser).id),
  }),
]);
```

`HttpRequest` exists only while a request is handled. Injecting it anywhere
else, such as in a service or a start hook, throws, and so does injecting a
provider like `CurrentUser` that needs it.

## Forms and uploads

List accepted formats in `accepts`: `json`, `form` or `multipart`. Fields are
strings, files are `File`s.

```ts
r.post('/avatar', {
  accepts: ['multipart'],
  body: z.object({ image: z.file().mime(['image/png']).max(2_000_000) }),
  handler: async ({ body }) => {
    await inject(Avatars).save(body.image.name, await body.image.bytes());
    return noContent();
  },
});
```

Routes that accept forms and authenticate with cookies need CSRF protection.

A body can have `http.bodyLimit` bytes, `1mb` by default. Give a route that
takes more a `bodyLimit` of its own, so that the others stay small. On a group
it applies to every route inside:

```ts
r.post('/snapshot', {
  bodyLimit: '64mb',
  body: Snapshot,
  handler: ({ body }) => inject(Snapshots).save(body),
});
```

The whole body is held in memory while it is read and validated, and the time
it takes to arrive counts towards `http.requestTimeout`.

`body: upload()` streams the body to the handler instead of reading it into
memory:

```ts
r.put('/files/:name', {
  body: upload({ limit: '5gb', types: ['image/*', 'application/pdf'] }),
  handler: async ({ params, body, signal }) => {
    await pipeline(body, createWriteStream(`/data/${params.name}`), { signal });
    return noContent();
  },
});
```

`accepts: ['multipart']` reads the whole form into memory, within
`http.bodyLimit`. For large files, declare `upload()` and read the form part
by part with `body.parts()`. Each part streams as it arrives: read it,
pipe it, or leave it, and the next part skips whatever is left.

```ts
r.post('/photos', {
  body: upload({ limit: '1gb', types: ['multipart/form-data'] }),
  handler: async ({ body }) => {
    const fields: Record<string, string> = {};
    for await (const part of body.parts({ maxParts: 20 })) {
      if (part.filename === undefined) {
        fields[part.name] = await part.text();
      } else {
        await pipeline(part, createWriteStream(`/data/${randomUUID()}`));
      }
    }
    return created(fields);
  },
});
```

Fields (parts without a filename) are limited to `maxFieldSize`, `64kb` by
default, and a form to `maxParts` parts, 100 by default. Both answer 413
past the limit. A malformed body answers 400, and a body that is not
`multipart/form-data` answers 415. Never use `part.filename` as a path: it is
whatever the client sent.

### Resumable uploads

A large file on a poor connection rarely arrives in one go.
`resumableUploads()` adds routes for uploads that go on where they stopped, by
the [tus](https://tus.io) protocol, for clients such as `tus-js-client` and
Uppy:

```ts
provideRoutes(
  resumableUploads('/uploads', {
    storage: () => inject(Storage), // from @tessellation/storage
    limit: '5gb',
    middleware: [authenticated()],
    accept: ({ size, metadata }) => {
      if (!metadata.filetype?.startsWith('video/')) {
        throw forbidden('Only videos.');
      }
    },
    finished: async ({ id, metadata, stream }) => {
      await inject(Storage).put(`videos/${id}`, stream(), {
        contentType: metadata.filetype,
      });
    },
  }),
);
```

```ts
new tus.Upload(file, {
  endpoint: '/uploads',
  metadata: { filename: file.name, filetype: file.type },
}).start();
```

- What arrives is stored in parts of `partSize`, `8mb` by default, so any
  instance can take the next request. Each upload in progress holds up to one
  part in memory.
- `finished` runs in the request that brings the last bytes. If it throws, the
  client sees the error, and it runs again when the client retries, so make it
  safe to repeat. The parts are deleted afterwards.
- Every call of `stream()` reads the same bytes, whatever the client still sends,
  so a file can be scanned first and stored after.
- An upload that has not finished within `expires`, `24h` by default, is
  deleted, by the next one to start.
- The metadata is whatever the client sent. Never use `filename` as a path.
- For a page on another origin, let it read the headers:
  `cors.exposedHeaders: [Location, Upload-Offset, Upload-Length, Tus-Resumable]`.

## Streaming and server-sent events

```ts
r.get('/backup.tar', {
  handler: ({ signal }) =>
    stream(inject(Backups).read({ signal }), {
      contentType: 'application/x-tar',
    }),
});

r.get('/orders.csv', {
  handler: () =>
    csv(inject(Database).from(orders).stream(), {
      filename: 'orders.csv',
      columns: { id: 'Order', total: 'Total' },
      spreadsheet: true,
    }),
});

r.get('/orders/events', {
  handler: () =>
    sse((events) => events.subscribe(inject(OrderEvents), { event: 'order' })),
});
```

A server that shuts down waits for a `stream()` to finish, and ends event streams at
once: those of `sse()`, and a `stream()` whose `contentType` is `text/event-stream`.

`events.subscribe()` sends the values of a [topic](../core#topics) until the
stream ends, with the topic's `key` and `replay` options, an `event` type and a
`filter`. Each value is encoded once however many streams it goes to.

A `filter` runs for the client of the stream, whoever publishes, so it can use
`principal()` to leave out what is not theirs:

```ts
events.subscribe(inject(OrderEvents), {
  filter: (order) => order.ownerId === principal().id,
});
```

So does any other listener that you add in the function you pass to `sse()`. To
send anything else, such as an `id`, subscribe yourself and return the function that
unsubscribes:

```ts
r.get('/rides/:riderId', {
  handler: ({ params }) =>
    sse((events) =>
      inject(RideState).subscribe(
        (ride) => events.send({ id: String(ride.version), data: ride }),
        { key: params.riderId },
      ),
    ),
});
```

Some values have nothing that publishes a change, such as a reading that gets old,
or a row that another process writes. `events.watch()` looks at one every so often,
and sends it when its JSON has changed:

```ts
r.get('/runs/:id/events', {
  handler: ({ params }) =>
    sse((events) =>
      events.watch(() => inject(Runs).detail(params.id), {
        every: '2s',
        until: (run) => run.status === 'done',
      }),
    ),
});
```

- It looks at once, and then `every` 2 seconds after the last look has finished.
- `until` ends the stream after the first value it accepts, which is still sent.
- A look that fails ends the stream. With `onError`, you can send something else,
  and it keeps looking.
- A look gets a `signal`, which aborts when the client leaves.

Each stream looks for itself. When many clients watch the same thing, publish it to
a topic from one place instead.

`r.events()` declares the events of a stream, so that they are typed here and in
the [typed client](#live-updates), and only declared properties are sent:

```ts
r.events('/orders/events', {
  events: { order: Order, cancelled: z.object({ id: z.number() }) },
  open: (events, { params, request }) =>
    events.subscribe(inject(OrderEvents), { event: 'order' }),
});
```

`events.watch()` works here as well, with the `event` to send. The route takes the
options of a `get` route and of `sse()`. To let clients catch up
after a dropped connection, send events with an `id`, and start from
`request.headers['last-event-id']` when it is there.

With `http.compression` enabled, streams of text, JSON, XML and the like are
compressed as they go, and whatever the source has produced is sent whenever it
pauses. Server-sent events are compressed only with
`sse(source, { compress: true })`, since every open stream then holds a
compressor's memory. A response that already has a `content-encoding`, or
`cache-control: no-transform`, is left alone.

## Files and static assets

```ts
r.get('/clips/:id', {
  handler: async ({ params }) => file(await inject(Clips).path(params.id)),
});

provideRoutes(
  api,
  staticFiles('/', { root: 'public', fallback: 'index.html' }),
);
```

`file()` streams a file from disk with a type found from its extension. It
answers `If-None-Match` and `If-Modified-Since` with 304 and a single `Range`
with 206 or 416, honouring `If-Range`. It rejects with a 404 if the path is not
a file. Options: `contentType`, `download` (`true` or a file name), `filename`
(the name to save it under when browsers show it), `maxAge`, `immutable` and
`headers`.

`storedFile()` does the same for a file in a
[storage](../storage), with the same options:

```ts
r.get('/clips/:id', {
  handler: ({ params }) =>
    storedFile(inject(Storage), `clips/${params.id}`, {
      filename: 'Clip 7.mp4',
      maxAge: '1h',
    }),
});
```

It reads only the bytes that it sends, and none for a 304. The content type is
the stored one, which may be whatever an uploader said. Pages, SVG and XML are
therefore sent with `content-security-policy: sandbox`, so that their scripts
don't run on your site. Pass `contentType`, or the header, to decide yourself.
Any object with `stat()` and `get()` like those of a storage works.

`staticFiles(path, options)` serves a directory as routes left out of the
OpenAPI document. It never serves paths that leave the directory, or names
that start with a dot other than `.well-known` unless `dotfiles` is set.
Symlinks are followed while they stay inside the directory; one that leads
out of it is not served unless `followSymlinks` is set. A
directory gets its `index` (default `index.html`), and its path without a
trailing slash redirects to the path with one. By default, clients revalidate
every time and get a 304 while a file is unchanged. Hashed assets can set
`maxAge` and `immutable` instead. `fallback` is sent, uncached, to browsers
asking for a page that matches no file: `index.html` for a client-routed app.
Files of up to 256 KB are kept in memory, 16 MB of them unless `memory` says
otherwise, and read again when they change.

Files are not compressed on the way out, whatever `http.compression` says.
Compress them once in the build instead, and set `precompressed`: `app.js.br`,
`app.js.zst` or `app.js.gz` is then sent for `app.js` to clients that accept
it. Rebuild them with the file they stand for, as their contents aren't
checked against it.

## Web apps with Vite

`provideVite()` serves a web app made with [Vite](https://vite.dev), such as one
in React, Vue or Svelte, beside the API and on the same port:

```sh
pnpm create vite web
pnpm add -D vite
```

```ts
import { provideVite } from '@tessellation/http/vite';

providers: [
  provideRoutes(orders, customers),
  provideVite(), // web/, or provideVite({ root: 'client' })
  provideHttp({ prefix: '/api' }),
];
```

```yaml
# config/application-dev.yaml
vite:
  dev: true
```

- With `vite.dev` on, the application starts Vite's development server and passes
  requests on to it. Changes show in the browser as you save them. There is no
  second command to run, no proxy to set up and no CORS.
- Otherwise it serves what `vite build web` made, in `web/dist`. Files in
  `assets/` have a hash in their name, so browsers keep them for a year. Vite is
  not needed then, only the built files.
- Paths that match no route or file get `index.html`, so the app can route in the
  browser. It is outside the server's `prefix`.
- To serve it elsewhere than `/`, set `path` here and `base` in the Vite config.
- A content security policy has to allow inline scripts and WebSockets to
  `localhost` in development.

For pages made on the server, `viteTags()` gives the tags that load an entry with
its styles, and hot reloading in development:

```ts
import { viteTags } from '@tessellation/http/vite';

r.get('/checkout', {
  handler: async () =>
    html`<!doctype html>
      <head>
        ${await viteTags('src/checkout.ts')}
      </head>
      <body>
        ...
      </body>`,
});
```

It needs `build: { manifest: true, rolldownOptions: { input: ['src/checkout.ts'] } }`
in the Vite config. Rendering components on the server is up to your framework.

## Reverse proxy

```ts
routes('/', { middleware: [authenticated()] }, (r) => [
  proxy('/weight', { target: 'http://weight:3000' }),
  r.get('/report', {
    handler: (context) =>
      forward(context, 'http://reports:3000/latest', {
        headers: { authorization: `Bearer ${serviceToken}` },
      }),
  }),
]);
```

`proxy(path, { target })` forwards GET, HEAD, POST, PUT, PATCH and DELETE
under `path`, keeping the rest of the path as sent and the query:
`/weight/measurements?days=7` goes to `http://weight:3000/measurements?days=7`.
`forward(context, url)` does the same for one request from a handler. Its `method`
option is for an upstream route with another method, such as a POST that answers
with the event stream of a GET.

`target` can be a function, which runs for each request in the injection context, so
that the address comes from the settings:

```ts
proxy('/weather', {
  name: 'weather',
  target: () => inject(ServicesConfig).weather,
}),
```

Check the address in the settings with `z.url({ protocol: /^https?$/ })`, so that the
application doesn't start with a wrong one.

The answer streams back, server-sent events included, and the upstream
request is aborted when the client goes away. Request bodies stream too (up to
`bodyLimit`). A redirect goes back to the client; the server doesn't follow it.

Only listed headers cross. On the way out: `accept`, `authorization`,
`content-type`, the conditional and range headers, and `last-event-id`. On the
way back: the content, caching and range headers, `location`, `retry-after`
and `www-authenticate`. `requestHeaders` and `responseHeaders` add to those
lists, `cookies: true` passes cookies both ways, and `headers` sets headers on
the upstream request. The upstream request also gets `x-forwarded-for`,
`x-forwarded-host` and a `traceparent` from its client span, which has the
upstream's URL without the query.

If the upstream can't be reached the answer is a 502 (`upstream_unreachable`).
If it hasn't sent its headers within `timeout` (default 30s) the answer is a
504 (`upstream_timeout`). For a longer `timeout`, raise the
[`requestTimeout`](#slow-routes) of the route or its group above it too, or that
answers with a 503 first. The log says which host it was; the answer doesn't.
With a `name`, the answer and the client span say which upstream it was: "The weather
service could not be reached."

## Server-rendered HTML

```ts
const row = (recipe: Recipe) =>
  html`<li><a href="/recipes/${recipe.id}">${recipe.name}</a></li>`;

r.get('/recipes', {
  handler: async () =>
    html`<ul>
      ${(await inject(Recipes).all()).map(row)}
    </ul>`,
});
```

`html` escapes every interpolated string, in text and in quoted attributes.
Interpolated `html` fragments stay markup, so components are plain functions.
Lists render item by item, `null`, `undefined` and booleans render nothing, and
objects and promises are refused. `html.unsafe(markup)` passes trusted markup
through as is.

A handler that returns `html` sends `text/html; charset=utf-8`, with ETags
and compression as for any other body; `reply(404, page)` sets the
status. `html` is also sent as is as server-sent event data. Escaping doesn't
make a URL safe: check the scheme of user-supplied links yourself.

## WebSockets

```ts
interface ChatMessage {
  room: string;
  from: string;
  text: string;
}

const ChatMessages = defineTopic<ChatMessage, string>('chat', {
  key: (message) => message.room,
});

r.websocket('/rooms/:room', {
  middleware: [authenticated()],
  upgrade: ({ params }) => ({ room: params.room, user: principal().id }),
  open: (socket) =>
    socket.subscribe(inject(ChatMessages), {
      key: socket.data.room,
      filter: (message) => message.from !== socket.id,
      encode: (message) => message.text,
    }),
  message: (socket, text) =>
    inject(ChatMessages).publish({
      room: socket.data.room,
      from: socket.id,
      text: `${socket.data.user}: ${String(text)}`,
    }),
});

inject(ChatMessages).publish({ room: 'lobby', from: 'server', text: 'hi' });
```

WebSockets use the same topics as server-sent events and services:
`defineTopic()` from `@tessellation/core`.

- `socket.subscribe()` sends each value, JSON-encoded unless `encode` says
  otherwise, until the socket closes. A value is encoded once for all the
  sockets that pass the same function, so with many of them define `encode`
  outside `open`.
- Every subscriber gets every value, the publishing socket included. Pass
  `filter` to leave some out, such as a socket's own messages. It runs for the
  client of the socket, whoever publishes, so `principal()` works in it.
- Messages fan out from the topic, once per subscribed socket. With
  `topics.backend: redis` that includes the sockets on other replicas.

The upgrade request goes through middleware and validation, and handlers run
in its async context.

With `receives` and `sends`, messages are JSON checked against a schema, and the
[typed client](#live-updates) can connect to the route:

```ts
r.websocket('/rooms/:room', {
  receives: z.object({ text: z.string().max(500) }),
  sends: z.object({ from: z.string(), text: z.string() }),
  upgrade: ({ params }) => ({ room: params.room }),
  open: (socket) =>
    socket.subscribe(inject(ChatMessages), { key: socket.data.room }),
  message: (socket, { text }) => inject(Chat).say(socket.data, text),
  invalid: (socket, problem) => socket.send({ from: 'server', text: problem }),
});
```

`message` gets what `receives` accepted. A message it refuses goes to `invalid`
or, without that handler, closes the socket with 1007. Only the properties
`sends` declares are sent, by `subscribe()` too unless it is given an `encode`.

`protocols` lists the subprotocols an endpoint speaks. The first one a client
offers that is listed becomes `socket.protocol`; a client that offers only
others is refused with 400, and one that offers none connects with an empty
`socket.protocol`:

```ts
r.websocket('/graphql', {
  protocols: ['graphql-transport-ws'],
  message: (socket, text) => inject(GraphQl).receive(socket, text),
});
```

Browsers send cookies with WebSocket upgrades from any site and CORS does not
apply to them, so the upgrade is refused with 403 when its `Origin` is
neither the server's own host nor listed in `http.websocket.origins` (which
defaults to `cors.origins`). Requests without an `Origin`, from clients that
are not browsers, are let through. `origins: ['*']` turns the check off.

### Presence

`socket.join()` adds someone to a
[presence](../core#presence) until the socket closes, and `socket.subscribe()`
follows who comes and goes:

```ts
const RoomPresence = definePresence<{ name: string }>('rooms', { grace: '5s' });

r.websocket('/rooms/:room', {
  middleware: [authenticated()],
  upgrade: async ({ params }) => ({
    room: params.room,
    user: await inject(Users).get(principal().id),
  }),
  open: (socket) => {
    const { room: key, user } = socket.data;
    socket.join(inject(RoomPresence), {
      key,
      id: user.id,
      value: { name: user.name },
    });
    socket.subscribe(inject(RoomPresence), { key });
  },
});
```

The push form of `sse()` and `r.events()` have the same `events.join()`.

## Cookies

```ts
reply(200, user).cookie('sid', session.id, { maxAge: '7d' });
noContent().clearCookie('sid');
request.cookie('sid');
```

Cookies are `HttpOnly`, `Secure`, `SameSite=Lax` and `Path=/` by default.
A `Reply` is immutable: `header()`, `cookie()` and `clearCookie()` return a
copy, so middleware returns the reply it changed:

```ts
const response = await next();
return response.header('x-frame-options', 'DENY');
```

## Cross-site request forgery

Apps that authenticate with cookies should refuse writes that other sites make
on their users' behalf. `csrf()` checks the `Sec-Fetch-Site` header browsers
send (or `Origin`, from older browsers) on every request that is not `GET`,
`HEAD` or `OPTIONS`, and answers 403 to cross-origin ones:

```ts
provideHttpMiddleware(csrf({ origins: ['https://admin.example.com'] }));
```

The app's own origin is always allowed; `origins` lists others, and
`allowSameSite: true` allows sibling subdomains. Requests with neither header,
from servers and command-line tools, are let through: they carry no browser
cookies. There are no tokens to issue or check.

## Authentication

```ts
provideAuth(
  () => apiKeyAuth({ keys: inject(AuthConfig).apiKeys }),
  jwtAuth({
    jwksUrl: 'https://id.example.com/.well-known/jwks.json',
    audience: 'api',
  }),
);

r.get('/me', {
  middleware: [authenticated()],
  handler: () => principal(),
});
r.delete('/:id', { middleware: [requireRoles('admin')], handler });
r.post('/:id/publish', {
  middleware: [authorize((p) => p.claims['plan'] === 'pro')],
  handler,
});
```

`jwtAuth()` refuses tokens without `exp` (`requireExpiration: false` accepts
them), and with `maxAge` also tokens issued (`iat`) longer ago than that. A
JWK's declared `alg`, and an EC key's curve, must match the token's algorithm.
RSA keys need at least 2048 bits, and `jwksUrl` must use HTTPS unless it
points at localhost.

`issuer`, `audience` and `type` are only checked when they are given.
`undefined` for one of them throws, since it usually comes from a setting that
is missing. To make one optional, leave it out:
`...(audience !== undefined && { audience })`.

An identity provider often signs id tokens with the same key as its access
tokens, and for the same audience when that is the client id. Set
`type: 'at+jwt'` when the provider marks its access tokens so (RFC 9068), and
nothing else it signs is accepted. Many providers write `JWT` in every token;
look at the `typ` header of one before you set it.

An application with routes that use `authenticated()`, `requireRoles()` or
`authorize()` doesn't start without `provideAuth()`, since they would refuse
everyone.

`principal()` returns the current request's principal and throws 401 when
there is none; `principal({ optional: true })` returns `undefined` instead.
With `jwtAuth()`, that 401 has `WWW-Authenticate: Bearer`. API keys and session
cookies have no such challenge, so on their own they leave the header out.

To call another service for the same user, pass on the token that `jwtAuth()`
checked. `credential()` returns it as a `Secret`:

```ts
provideHttpClient(Weather, {
  baseUrl: 'https://weather.internal',
  headers: () => ({ authorization: `Bearer ${credential().reveal()}` }),
});
```

- The client sends it only to the origin of `baseUrl`, also after a redirect.
  The other service has to accept the token, so its audience must cover both.
- It throws 401 when nobody is signed in, and 403 for a session or an API key,
  which only this application takes. `credential({ optional: true })` returns
  `undefined` for all of these.
- The principal doesn't contain it, so logging or returning one is safe.
- In a strategy of your own, return `withCredential(principal, token)`.

`forMethods(methods, middleware)` applies middleware only to routes with those
methods, so a group can require authentication for writes alone. Routes it
skips leave it out of their OpenAPI document too:

```ts
routes(
  '/projects',
  { middleware: [forMethods(WRITE_METHODS, authenticated())] },
  (r) => [r.get('/', { handler: list }), r.post('/', { handler: create })],
);
```

For keys that shouldn't do everything their owner can, set `optIn: true`. They
then get a 403 except on routes with `acceptAuth()`:

```ts
provideAuth(sessionAuth(), apiKeyAuth({ keys: findKey, optIn: true }));

r.get('/orders', {
  middleware: [authenticated(), acceptAuth('apiKey')],
  handler: list,
});
```

For keys that your users make and revoke themselves, see
[`defineApiKeys()`](../accounts#api-keys) in `@tessellation/accounts`.

Implement `AuthStrategy` for other schemes. Its `authenticate()` finds the
principal, and an optional `middleware` runs around the request, to change the
reply. Set `challenge`, such as `Basic realm="api"`, for the `WWW-Authenticate`
header of a 401; a strategy whose `scheme` is a bearer one has it already.

### Policies

`requireRoles()` and `authorize()` look only at who is asking. When it also
depends on what they ask for, keep the rules together in a policy:

```ts
export const projectPolicy = definePolicy(
  {
    create: (who) => who !== undefined,
    read: (who, project: Project) =>
      project.public || project.ownerId === who?.id,
    delete: (who, project: Project) => project.ownerId === who?.id,
  },
  { visible: 'read' },
);

r.delete('/:id', {
  handler: async ({ params }) => {
    const project = await inject(Projects).byId(params.id);
    await projectPolicy.check('delete', project);
    await inject(Projects).delete(project);
  },
});
```

- `check()` throws 401 for a request without credentials and 403 for one that
  may not do it. With `visible`, whoever can't `read` the project gets a 404
  instead, so that the reply doesn't tell that it exists.
- `allows()` returns a boolean. `actions(project)` returns one for every rule,
  for a page to know which buttons to show.
- Rules run in the injection context and can be async, such as to look up a
  team. `projectPolicy.rules.read(who, project)` calls one in a test.
- A list needs a condition in its query, so that the database leaves out what
  the user can't read.

### Sessions and passwords

[`@tessellation/accounts`](../accounts) builds sign-up, sign-in, password reset
and two-factor codes on what follows. Use it, or write your own.

`sessionAuth()` signs people in with a cookie. `signIn()` starts a session,
and `signOut()` ends it:

```ts
provideAuth(sessionAuth({ idleTimeout: '14d', maxAge: '90d' }));

r.post('/login', {
  body: Credentials,
  handler: async ({ body }) => {
    const user = await inject(Users).byEmail(body.email);
    const valid = await verifyPassword(body.password, user?.passwordHash);
    if (user === undefined || !valid) {
      throw unauthorized('The email or password is wrong.');
    }
    await signIn({ id: user.id, roles: user.roles });
    return noContent();
  },
});
```

`principal()` returns who signed in from the next request on. A session ends
after `idleTimeout` (7 days) without use and after `maxAge` (30 days) whatever
happens. `signOutEverywhere(userId, { keepCurrent: true })` ends the others,
for after a password change.

- The cookie is `HttpOnly`, `Secure` and `SameSite=Lax`. Browsers accept that
  on `http://localhost`, but for Safari; set `cookie: { secure: false }` there.
- The store holds only a hash of the cookie's token, and each sign-in makes a
  new one.
- Writes from another origin that carry the cookie get 403, as with `csrf()`;
  list the origins to allow in `csrf: { origins }`.
- `principal: (stored) => inject(Users).principalOf(stored.id)` reads roles
  afresh on each request rather than when the user signed in. Returning
  `undefined` ends the session.

Sessions live in memory by default, so they end with the process and only that
process knows them. Provide `RedisSessionStore` from `@tessellation/redis` as
`SESSION_STORE` to keep and share them, which more than one instance or
process needs.

`hashPassword()` uses Argon2id, and its result carries its salt and cost.
`verifyPassword(password, undefined)` takes as long as a wrong password, so
timing doesn't tell who has an account. `needsRehash(hash)` says when to hash
again after a sign-in, because the cost has gone up. Limit the rate of sign-in
attempts with `rateLimit()`.

### Signing in with Google, GitHub and others

`oauthLogin()` makes the two routes that sign users in with another provider:
`GET /login/google` sends them there, and `GET /login/google/callback` is the
redirect URI to register with the provider:

```ts
provideRoutes(
  oauthLogin('/login/google', () => ({
    origin: 'https://app.example.com',
    issuer: 'https://accounts.google.com',
    clientId: inject(LoginConfig).googleId,
    clientSecret: inject(LoginConfig).googleSecret.reveal(),
    onLogin: async ({ claims }) => {
      const user = await inject(Users).fromGoogle(claims);
      await signIn({ id: user.id, roles: user.roles });
    },
  })),
);
```

`issuer` works for any provider with OpenID Connect. For one without, give its
`endpoints` instead, and `claims` are its user info:

```ts
oauthLogin('/login/github', () => ({
  ...,
  scopes: ['read:user'],
  endpoints: {
    authorization: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    userInfo: 'https://api.github.com/user',
  },
}));
```

- Find users by the provider and its id for them: `claims.sub`, or `claims.id`
  for GitHub. An email address can change hands, so link an existing account by
  one only when `claims.email_verified` is true and you trust the provider.
- `/login/google?returnTo=/orders` sends the user to `/orders` afterwards. Only
  paths on `origin` work. `onLogin` can return a reply to do something else.
- `tokens` holds the access token, to call the provider's API with.
- `onFailure: (error) => redirect('/login?failed', 303)` shows failed sign-ins
  your way. `error.code` is `login_denied`, `login_expired` or `login_failed`.

### Passkeys

`passkeys()` signs people in with a fingerprint, face or PIN on their device in
place of a password. A signed-in user adds a passkey with the first two routes,
and the other two sign in with it:

```ts
const keys = passkeys({
  origin: 'https://app.example.com',
  name: 'Example',
  secret: config.passkeySecret, // at least 32 bytes, the same in every instance
});

r.post('/passkeys/options', {
  middleware: [authenticated()],
  handler: async () => {
    const user = await inject(Users).byId(principal().id);
    return keys.registrationOptions({ id: user.id, name: user.email });
  },
});
r.post('/passkeys', {
  middleware: [authenticated()],
  body: z.unknown(),
  handler: async ({ body }) => {
    await inject(StoredPasskeys).add(await keys.register(body, principal().id));
    return noContent();
  },
});
r.post('/login/passkey/options', { handler: () => keys.loginOptions() });
r.post('/login/passkey', {
  body: z.unknown(),
  handler: async ({ body }) => {
    const stored = inject(StoredPasskeys);
    const { passkey, counter, backedUp } = await keys.login(body, (id) =>
      stored.byId(id),
    );
    await stored.update(passkey.id, { counter, backedUp });
    await signIn({ id: passkey.userId });
    return noContent();
  },
});
```

Browsers need no library:

```ts
const options = PublicKeyCredential.parseCreationOptionsFromJSON(sent);
const credential = await navigator.credentials.create({ publicKey: options });
await post('/passkeys', credential.toJSON());

const options = PublicKeyCredential.parseRequestOptionsFromJSON(sent);
const credential = await navigator.credentials.get({ publicKey: options });
await post('/login/passkey', credential.toJSON());
```

- Store each passkey's `id`, `userId`, `publicKey` and `counter`. A user can
  have several, and needs another way in after losing all of them.
- `backedUp` says whether a passkey is synced, and so outlives the device. Store it
  to show it, and again at each `login()`, since people turn syncing on later.
- `transports` says how the browser reaches a passkey, such as `internal` or `usb`.
  Store it too, and pass the user's passkeys to `registrationOptions(user, existing)`,
  so that none is made twice on a device, and to `loginOptions(allowed)`.
- Passkeys belong to a `domain`, by default the origin's host. Changing it
  later loses them all, so choose the parent domain now if subdomains may need
  them.
- Challenges are signed with `secret`, last `timeout` (5 minutes) and work
  once. `IDEMPOTENCY_STORE` remembers the used ones, so share it between
  instances with `RedisIdempotencyStore`.
- Devices must check who is using them, unless `userVerification` is
  `preferred`. Attestation, which tells the make of the device, is not checked.

Passkeys that another library made keep working, so users don't have to add them
again. `domain` has to be the domain (`rpID`) they were made for. From
`@simplewebauthn/server`, store:

| Here         | There                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `id`         | `credential.id`, before version 11 `credentialID`; as base64url if it is bytes                                            |
| `publicKey`  | `credential.publicKey`, before version 11 `credentialPublicKey`: `Buffer.from(bytes).toString('base64url')`               |
| `counter`    | `counter`                                                                                                                 |
| `transports` | `credential.transports`                                                                                                   |
| `userHandle` | `user.id` of the registration options, in base64url. It is random unless you set `userID`, and part of the passkey itself |

Leave `userHandle` out for passkeys that `register()` returns: theirs is the
`userId`.

The other library can use the passkeys that `register()` returns too, such as after a
rollback: their `publicKey` is the same COSE key, in base64url. Up to version 4.1.1 it
was an SPKI key, which `login()` still accepts, but other libraries don't.

### Issuing tokens

`jwtSigner()` issues tokens that `jwtAuth()` accepts, valid for 15 minutes
unless `expiresIn` says otherwise:

```ts
const signer = jwtSigner({
  privateKey: config.privateKey,
  keyId: '2026-12',
  issuer: 'https://api.example.com',
  audience: 'api',
});
const token = signer.sign({ sub: user.id, roles: user.roles });

r.get('/.well-known/jwks.json', { handler: () => signer.jwks });
```

A `secret` signs with HS256, and a private key with what suits it. Other
services verify with the public key in `jwks`. `type: 'at+jwt'` marks tokens as
access tokens, for services that check. `jwtVerifier()` checks a token
that didn't arrive as a bearer token, such as one in an invitation link.

### One-time codes

For a second step at sign-in, `createTotpSecret()` makes a secret for the
user's authenticator app, and `totpUri()` the link to show as a QR code.
`verifyTotp()` checks a code and returns its time step. Store the step and
pass it as `after`, so that nobody can use the code again:

```ts
const step = verifyTotp(body.code, user.totpSecret, { after: user.totpStep });
if (step === undefined) {
  throw unauthorized('The code is wrong.');
}
await users.update({ id: user.id }, { totpStep: step });
await signIn({ id: user.id, roles: user.roles });
```

Ask for one code before turning the second step on, to know the app has the
secret. `createRecoveryCodes()` returns codes for a lost phone, with the
`hashes` to store; delete the hash that `matchRecoveryCode()` returns. Call
`signIn()` only after both steps. Between them, prove the first with a token
from `jwtSigner()` that lasts a few minutes and has an `audience` of its own.
Six digits can be guessed, so limit attempts per user with `rateLimit()`.

## Signed URLs

`signedUrl()` makes a link that opens one route for a while, for someone who
isn't signed in. It needs `provideEncryption()` from `@tessellation/core`.
`signed()` guards the route:

```ts
r.get('/:id', { name: 'invoice', middleware: [signed()], handler });

const path = signedUrl('invoice', {
  params: { id },
  query: { format: 'pdf' },
  expiresIn: '7d',
});
await inject(Mailer).send(invoiceMail(publicUrl(path)));
```

The signature covers the method, the path and the query, so nobody can turn
the link into one for another invoice. A changed link gets a 403 with the code
`invalid_link`, and an old one `expired_link`. Anyone who has the link can use
it until then. The server's `http.prefix` is part of the path: a proxy that
rewrites paths breaks the signature.

## Webhooks

`verifyWebhook()` lets through only webhooks signed by their sender, and
answers 401 to others and to ones signed more than 5 minutes ago:

```ts
r.post('/webhooks/stripe', {
  middleware: [verifyWebhook({ scheme: 'stripe', secret: config.stripeSecret })],
  body: StripeEvent,
  handler: async ({ body }) => { ... },
});
```

`scheme` is `github`, `slack`, `stripe` or `standard`, the default, for
[Standard Webhooks](https://www.standardwebhooks.com). Senders deliver some
events twice. To handle each once, add
`idempotent({ header: 'webhook-id', required: true })` after it, or
`x-github-delivery` for GitHub. Stripe and Slack put the event's id in the
body, so remember the ids you have handled.

### Sending webhooks

To send your own, give each receiver a secret from `createWebhookSecret()`, and
deliver in a job, so that a receiver that is down gets the event later:

```ts
export const Deliveries = defineQueue<Delivery>('deliveries', {
  attempts: 12,
  backoff: '10s',
});

provideWorker({
  queue: Deliveries,
  run: async ({ data, signal }) => {
    const endpoint = await inject(Endpoints).byId(data.endpointId);
    try {
      await sendWebhook(endpoint, data.event, { signal });
    } catch (error) {
      if (error instanceof WebhookDeliveryError && error.gone) {
        return inject(Endpoints).disable(endpoint);
      }
      throw error;
    }
  },
});

await inject(Deliveries).addMany(
  endpoints.map(({ id }) => ({ data: { endpointId: id, event } })),
);
```

- An `event` has an `id`, a `type` such as `order.paid` and its `data`. Keep the
  `id` the same for every attempt, so that receivers can tell they had it.
- Any answer but a 2xx throws, as do redirects and no answer within `timeout`.
- It refuses URLs that lead into your own network, since users choose them:
  see [`publicFetch()`](../core#urls-from-users).
- `secret` can be a list, to change one without losing deliveries.
  `signWebhook()` returns only the headers, to send a body of another form.

## Push notifications

`provideWebPush()` sends notifications to browsers, also while the site is
closed, through the push service of each browser. No account is needed. Make a
pair of keys once with `createPushKeys()`:

```yaml
webPush:
  publicKey: BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVl...
  privateKey: ${env:PUSH_PRIVATE_KEY}
  subject: mailto:ops@shop.example
```

In the page, ask for a subscription and send it to your application, which
stores it for the user:

```ts
const worker = await navigator.serviceWorker.register('/worker.js');
const subscription = await worker.pushManager.subscribe({
  userVisibleOnly: true,
  applicationServerKey: publicKey, // inject(WebPush).publicKey
});
await api.post('/push-subscriptions', { body: subscription.toJSON() });
```

```ts
const Subscription = z.object({
  endpoint: z.url({ protocol: /^https$/ }),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
});
```

Then send whatever the service worker needs, best from a job, which tries
again:

```ts
try {
  await inject(WebPush).send(
    subscription,
    { title: 'Your order is on its way', url: '/orders/7' },
    { topic: 'order-7', ttl: '1d' },
  );
} catch (error) {
  if (error instanceof PushError && error.gone) {
    return inject(Subscriptions).delete(subscription.endpoint);
  }
  throw error;
}
```

```js
// worker.js
self.addEventListener('push', (event) => {
  const { title, url } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { data: { url } }));
});
self.addEventListener('notificationclick', (event) => {
  event.waitUntil(clients.openWindow(event.notification.data.url));
});
```

- A message can have 3993 bytes of JSON. It is encrypted, so the push service
  cannot read it.
- `topic` replaces an earlier message that was not delivered yet. `ttl` is how
  long to keep trying, 28 days by default. `urgency` says whether it may wake a
  phone.
- Subscriptions work only with the keys they were made with, so keep them.
- With `provideMetrics()`: `web_push_messages_total`, by outcome.

## Rate limiting

```ts
r.post('/login', {
  middleware: [rateLimit({ limit: 5, window: '1m', name: 'login' })],
  handler,
});
```

```yaml
http:
  rateLimits:
    global: { limit: 600, window: 1m }
    login: { limit: 10, by: principal }
```

- `http.rateLimits.global` limits every route. It is off unless its
  `limit` is set, and its window defaults to `1m`. To set it in code, use
  `provideConfig(HttpConfig, { rateLimits: { global: { limit: 600 } } })`;
  config still wins.
- A named `rateLimit()` shares one count across the routes it wraps.
  `http.rateLimits.<name>` overrides its `limit`, `window` and `by`.
- Without a `name`, each route it wraps is counted on its own.
- Clients are counted by IP, by `by: 'principal'` (the authenticated
  principal, falling back to the IP for anonymous requests) or by
  `key(context)`. Counting by a raw header would let a client dodge the
  limit by sending a new value each time, so count by the principal its
  credentials authenticate instead.
- IPv6 addresses count by their /64 network, since one client has all of it.
- The global limit runs before authentication, so it counts by IP only.

Provide `RATE_LIMIT_STORE` to share counts across instances, such as
`RedisRateLimitStore` from `@tessellation/redis`:
`provide(RATE_LIMIT_STORE, { useClass: RedisRateLimitStore })`.

## Idempotency keys

Clients retry writes after timeouts. `idempotent()` makes those retries safe:
the first request with an `Idempotency-Key` header runs, and a retry with the
same key gets the same response back, marked `idempotency-replayed: true`,
without running the handler again.

```ts
r.post('/payments', {
  middleware: [idempotent({ required: true, ttl: '24h' })],
  handler: ({ body }) => inject(Payments).charge(body),
});
```

- **Keys** are scoped to the route, the authenticated principal and the tenant of
  `tenancy()`: list `idempotent()` after it.
- **A retry that arrives while the first request still runs**, however long it
  takes, gets 409 with `retry-after`.
- **A key reused** with another path, query or body gets 422. Bodies are compared
  byte for byte, apart from the boundary of a multipart form; set
  `compareBody: false` if a client's retries carry something new, such as a
  timestamp. Bodies streamed with `upload()` are not compared.
- **Responses** are kept exactly as sent, with their headers and cookies. Those that
  ask for another try (408, 425, 429, 499 and 5xx), streams and files are not kept,
  so those requests run again.
- **In memory**, the newest 10,000 keys are kept, with up to 100 MB of responses. For
  more, provide `IDEMPOTENCY_STORE` with a
  `new MemoryIdempotencyStore({ maxKeys, maxSize })`. To share them between
  instances, provide it with `RedisIdempotencyStore` from `@tessellation/redis`.

## Response caching

`cached()` keeps the responses of a `GET` route and answers from there, without
running the handler. It uses [`Cache`](../core#caching) from core, so add
`provideCache()` to the providers. Responses are in memory, or shared by every
instance with `cache.backend: redis`:

```ts
r.get('/products/:id', {
  middleware: [
    cached({
      ttl: '1m',
      staleFor: '1h',
      shared: true,
      tags: ({ params }) => ['products', `product:${params['id']}`],
    }),
  ],
  handler: ({ params }) => inject(Products).get(params.id),
});

await inject(Cache).deleteByTag(`product:${id}`); // after a change
```

- **Who sees a response:** by default each signed-in principal has responses of
  their own, and a request with a `cookie` or `authorization` header but no
  principal isn't cached. `shared: true` serves the same response to everyone, so
  use it only where the handler doesn't look at who is asking. List it after
  `authenticated()` and the like; the application doesn't start otherwise.
  Each tenant of `tenancy()` has responses of its own, also with `shared: true`:
  list `cached()` after it.
  Without `provideAuth()`, name any other header that says who is asking, such as
  `x-api-key`, in `vary`.
- **What makes a response different:** the path and the query. Name the request
  headers the handler reads in `vary`, such as `['accept-language']`, or `['host']`
  where hosts show different things. `query: ['page']` ignores other parameters,
  so that a link with tracking parameters is answered from the cache too, and
  nobody can fill the cache with copies of one response.
- **`staleFor`** keeps answering at once after `ttl`, while one request replaces
  the response in the background.
- **Requests for a response that isn't there yet** wait for the first one, per
  process, instead of all running the handler.
- **Never kept:** errors, streams, files, responses that set a cookie, and those
  with `cache-control: no-store`, `no-cache` or `private`.

## Load shedding

With `http.loadShedding.enabled`, the server answers `503` with `Retry-After`
and the code `overloaded` while the process is past one of its limits:

```yaml
http:
  loadShedding:
    enabled: true
    maxEventLoopDelay: 500ms
    maxHeapUsed: 1.5gb
    maxRss: 2gb
    retryAfter: 10s
```

- **`maxEventLoopDelay`:** the mean event-loop delay over each sample, 500ms by
  default. It rises when the loop can't keep up, not for one slow callback.
- **`maxHeapUsed`:** 90% of V8's heap limit by default, so requests stop before
  the process runs out of memory.
- **`maxRss`:** off unless set. A container's memory limit is the usual value.
- **Samples** are taken every `sampleInterval`, 1s by default. The server sheds
  until a sample comes in under every limit.
- **Requests are refused before their body is read.** Shedding happens as the
  first global middleware.
- **Readiness:** the `http-load` check is down while overloaded, so an
  orchestrator sends traffic elsewhere. Set `readiness: false` to keep it up.
- **Logs and metrics:** the server logs a warning when shedding starts and an
  info line when it stops. `http_requests_shed_total` counts refused requests
  by reason.

`provideHealthServer()` answers probes on its own port, so they are never shed.

## Tracing

With [`provideTracing()`](../core#tracing) every request has a span, named after
its method and route. `trace: false` leaves out a route, or every route of a
group, with all that its handlers do: queries, calls and other spans. It suits
what a monitor or a probe requests every few seconds:

```ts
r.get('/', { trace: false, handler: () => ({ status: 'ok' }) });
r.group('/internal', { trace: false }, (r) => [
  r.get('/poll', { handler: poll }),
  r.post('/import', { trace: true, handler: importOrders }),
]);
```

For requests that no route answers, such as those of scanners, list the paths
in the configuration. `/*` at the end stands for all that is below a path:

```yaml
tracing:
  ignore: [/favicon.ico, /wp-admin/*]
```

A monitor may ask for a route that others use too, to check that all of it
works. Leave its requests out by a part of its `User-Agent`, in any case:

```yaml
tracing:
  ignoreUserAgents: [Blackbox Exporter, kube-probe]
```

Any client can choose its user agent, and so keep its requests out of the
traces. The access log and the metrics still have all of these requests.

Those metrics, with `provideMetrics()`, are `http_request_duration_seconds`, by
method, route and status, `http_requests_in_flight` and `websocket_connections`.

## API versions

`provideApiVersions()` serves several versions of an API at the same paths.
Clients choose one with the `api-version` header, and a new version only
repeats the routes it changes:

```ts
provideApiVersions({
  versions: ['2026-01-01', '2026-10-01'], // oldest first
  deprecated: {
    '2026-01-01': { since: '2026-10-01', sunset: '2027-10-01' },
  },
});

routes('/orders', (r) => [
  r.get('/', { versions: { before: '2026-10-01' }, handler: listOrders }),
  r.get('/', { versions: { from: '2026-10-01' }, handler: pageOrders }),
  r.post('/', { handler: createOrder }), // in every version
]);
```

- **`versions`** goes on a route or a group: `from` is the first version with it,
  and `before` the first one without it. A route outside the version asked for
  answers 404. Overlaps and unknown versions stop the application from starting.
- **Names** can be dates, numbers or anything else: the order of the list counts.
- **Requests without the header** get the oldest version, so that existing clients
  keep working, or the one in `default`. An unknown version answers 400.
- **Responses** carry the version in `api-version`, and vary by it for caches.
  Handlers read it from `request.apiVersion`.
- **OpenAPI** has a document for each version, which Swagger UI offers in a list:
  `/docs/versions/<version>/openapi.json`. `/docs/openapi.json` is the newest.
- **The typed client** sends the header from its `headers`. Put the routes that
  differ in a `routes()` tree for each version, so that each has a type of its own.
- **WebSockets** in browsers can't send the header, so they get the default.

To put versions in the path instead, use a group: `routes('/v2', ...)`.

`deprecated` works on one route too, with or without versions. Its responses
then have the `deprecation`, `sunset` and `link` headers, and OpenAPI marks it:

```ts
r.get('/report', {
  deprecated: {
    since: '2026-10-01',
    sunset: '2027-01-01',
    link: 'https://docs.example.com/reports',
  },
  handler: oldReport,
});
```

## OpenAPI and Swagger UI

With `http.docs.enabled: true`, Swagger UI is served at `/docs` and the
document at `/docs/openapi.json`, generated from route schemas and their
`summary`, `description`, `tags`, `operationId`, `deprecated` and `hidden`
options. Both are off by default, so a production API does not publish its
whole surface; turn them on in development config.

`node src/main.ts run openapi openapi.json` writes the document to a file, to
generate clients from or to compare in CI. It needs no database and no docs turned
on. With [API versions](#api-versions) it describes the newest one, or the one of
`--api-version`.

## Development dashboard

`provideDashboard()` shows what the application is doing, at `/dashboard`:

```ts
import { provideDashboard } from '@tessellation/http/dashboard';

providers: [provideDashboard(), provideHttp()];
```

```yaml
# config/application-dev.yaml
dashboard:
  enabled: true
```

- **Activity:** each request, job run and queue message, as it finishes. Open one
  for a timeline of its queries and calls, the logs it wrote, and queries that ran
  several times and could be one. It works without `provideTracing()`.
- **Logs**, **Jobs** (with a button to run one now), **Routes**, **Config** and
  **Health**.
- **Profile:** record what the process spends its time on, or what allocates the
  memory it keeps, while it works. The page shows the functions and who called
  them, and the file opens in Chrome DevTools and VS Code.

It is off unless `dashboard.enabled` is set, and then answers only requests from
the same machine, sent to it as `localhost`. Behind a container's port or a proxy,
set `localOnly: false` and give it `middleware` that signs people in. Like the
docs, it is outside the server's `prefix` and does not run its global middleware.

Logs are shown redacted, and queries without their parameters. In the
configuration, `settings.secret()` values are hidden, as are settings named like
a secret, but it can't tell for other names. Everything is kept in memory: the
last 200 traces (`history`) and 1000 log records.

## Tools for language models

`tool: true` on a route or group offers it to language models, through
[`@tessellation/mcp`](../mcp).

## Typed client

`createClient()` from `@tessellation/http/client` calls the API with the
paths, parameters, query, body and result typed from the route trees
themselves, with no code generation. Import the trees with `import type`, so
a browser bundle takes no server code:

```ts
import { createClient, HttpClientError } from '@tessellation/http/client';
import type { meRoutes, projectRoutes } from '../server/routes.js';

const api = createClient<typeof projectRoutes | typeof meRoutes>(
  'https://example.com/api',
  { headers: () => ({ 'x-api-key': key() }) },
);

const project = await api.post('/projects', { body: { name: 'Launch' } });
const tasks = await api.get('/projects/:projectId/tasks', {
  params: { projectId: project.id },
});
```

- Paths are the routes' full patterns, below the URL given to the client, which
  includes the server's `prefix`. A path with parameters requires `params`.
- `body` and `query` take what the route's schemas accept. A route with
  `upload()` takes `FormData`, a `Blob` or `URLSearchParams`, sent as is.
- A call resolves to the route's 2xx response body, as JSON: a `Date` in the
  schema arrives as a string. A route without a `response` schema resolves to
  `unknown`; a reply without a body, to `undefined`.
- Any other status throws an `HttpClientError` with `status`, the `response`,
  and the decoded `body`: the problem details for errors.
- `headers` may be a function, called for each request. `fetch` replaces the
  global one; `testFetch(app)` from `@tessellation/http/testing` sends the
  requests through an application in memory.

### Live updates

The same client reads the streams of `r.events()` routes and connects to the
`r.websocket()` routes that have `receives` or `sends`:

```ts
for await (const { event, data } of api.events('/orders/events')) {
  if (event === 'order') {
    show(data);
  }
}

const room = api.connect('/rooms/:room', {
  params: { room: 'lobby' },
  open: () => reload(),
  message: ({ from, text }) => show(from, text),
  close: ({ reconnecting }) => setOffline(reconnecting),
});
room.send({ text: 'hi' }); // false while not connected
room.close();
```

- Both connect again when the connection drops, after 1 second at first and up
  to 30 seconds later on. `reconnect: false` turns that off, and
  `reconnect: { delay, maxDelay }` changes it, in milliseconds. `signal` ends
  them.
- `events()` sends the last `id` it saw in `Last-Event-ID`. It also connects
  again after the server ends the stream, unless it answers 204. An answer such
  as 401 throws an `HttpClientError`; 408, 429 and most 5xx are tried again.
- `connect()` stops when the server closes with 1000, with a code that says the
  client did something wrong, such as 1008, or with one of your own from 4000.
  Messages sent while it was away are not repeated: `open` runs after each
  connect, so load what was missed there.
- A refused upgrade looks like a dropped connection to a WebSocket, so
  `connect()` keeps trying. Call `close()` once you know better.
- Browsers send cookies with a WebSocket but no `headers`. Elsewhere, pass a
  `webSocket` function to the client that opens one with headers.

## Testing

`testClient()` from `@tessellation/http/testing` sends requests through the
pipeline in memory and answers with standard `Response`s. In an application
from `createTestApplication()`, `http.transport` defaults to `none`, so no
port is opened; set it in the test's `config` to serve over a real socket.

```ts
import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';

await using running = await createTestApplication(app);
const ada = testClient(running, { headers: { 'x-api-key': adaKey } });

const response = await ada.post('/api/projects', { name: 'Launch' });
expect(response.status).toBe(201);
expect(await readJson(response, Project)).toMatchObject({ name: 'Launch' });

const page = await ada.get('/api/projects', {
  query: { page: 2, tag: ['a', 'b'] },
});

const grace = ada.withHeaders({ 'x-api-key': graceKey });
expect((await grace.delete(`/api/projects/${id}`)).status).toBe(403);
```

`get`, `post`, `put`, `patch` and `delete` are shortcuts for `fetch(path,
{ method, ... })`. Requests take:

- `query`: parameters appended to the path's query string. Arrays repeat the
  name; `undefined` values are left out.
- `json`: a value sent as JSON, even a string, with `content-type:
application/json` unless a header sets it. The second argument of `post`,
  `put` and `patch` is this value.
- `body`: a string or bytes, sent as is, or a form: `URLSearchParams`, or `FormData`
  for one with files. A form sets its content type, as with `fetch()`:
  `ada.fetch('/token', { method: 'POST', body: new URLSearchParams({ code }) })`.
- `signal`: aborting it is like the client disconnecting.

A response arrives as soon as its headers are known, and its body can be read as
it comes, so a stream that stays open can be tested too. Cancelling the body
is like the client disconnecting:

```ts
const response = await ada.get('/api/ticks');
for await (const text of response.body!.pipeThrough(new TextDecoderStream())) {
  if (text.includes('data: 1')) {
    break; // cancels the body, which aborts the `signal` of the stream
  }
}
```

`readJson(response, schema)` parses a response body and validates it with a
Standard Schema such as Zod, so a test reads typed values and fails on an
unexpected shape. `app.get(HttpServer).request(init)` dispatches one request
with the same options and answers with a `TestResponse`, once the whole body is
there. Its `json(schema)` checks the body the same way.

### Tokens of an identity provider

`testIssuer()` stands in for the provider whose tokens `jwtAuth({ jwksUrl })`
accepts. It signs any token that a test needs, and the application finds its keys
in memory, without a request:

```ts
import { testClient, testIssuer } from '@tessellation/http/testing';

const issuer = testIssuer({ issuer: 'https://id.test', audience: 'notes' });

await using running = await createTestApplication({
  ...app,
  providers: [...app.providers, issuer.provider],
  config: { auth: { issuer: issuer.url, jwksUrl: issuer.jwksUrl } },
});

const ada = testClient(running, { headers: issuer.bearer({ sub: 'ada' }) });
```

- `token(claims, options)` returns the token, and `bearer()` the header with it.
- For tokens that must be refused, pass another `aud` or `iss` among the claims,
  or the options `expiresIn: '-1h'`, `type` or `algorithm`.
- `rotate()` signs with new keys from then on. The application knows them at once,
  without waiting for `jwksCooldown`.
- `jwksUrl` is `/.well-known/jwks.json` under `issuer`. If the application makes
  the address itself, pass the same one: `testIssuer({ issuer, jwksUrl })`.

## Configuration

`provideHttp()` registers the `http` config section. Settings given to
`provideHttp()` are its defaults, so `provideHttp({ port: 3000 })` still
listens wherever `http.port` says.

```yaml
http:
  port: ${env:PORT:-8080}
  transport: auto
  bodyLimit: 1mb
  trustProxy: 1
  requestTimeout: 10s
  drainTimeout: 5s
  etag: false
  requestId: { enabled: true, header: x-request-id }
  compression: { enabled: true, encodings: [zstd, br, gzip] }
  securityHeaders: { hsts: 180d, contentSecurityPolicy: "default-src 'none'" }
  rateLimits: { global: { limit: 600, window: 1m } }
  loadShedding: { enabled: true, maxEventLoopDelay: 500ms }
  cors:
    origins: https://app.example.com, https://*.preview.example.com
    credentials: true
  websocket:
    { maxPayload: 64kb, maxBackpressure: 1mb, maxRunning: 100, idleTimeout: 2m }
  docs: { enabled: true, path: /docs, title: Users API, version: 1.0.0 }
```

`transport: auto` uses `Bun.serve` on Bun. On Node.js it uses uWebSockets.js
where the application has it, and `node:http` otherwise. With `tls` it uses
Node's server from the start.

### The faster server

uWebSockets.js answers more requests than `node:http` on the same machine
([benchmarks](../../benchmarks/http)). It is an optional peer dependency, so an
application on Node.js adds it for itself:

```sh
pnpm add uWebSockets.js@https://codeload.github.com/uNetworking/uWebSockets.js/tar.gz/c452ac24524cac8eedc6c08b3025038c6e349712
```

- It comes from GitHub, since its author doesn't publish it to npm. This is
  version 20.72.0, the one that `@tessellation/http` is tested with.
- `tessellation new` adds it to the applications it makes. In an Nx workspace,
  `nx migrate` adds it to those that come from version 3.
- It takes 91 MB, since it has binaries for every platform. It is of no use on
  Bun, with `tls`, or with `transport: node`.
- Without it, the server logs a warning when it starts on Node.js. If `node:http`
  is what you want, set `transport: node`.
- `transport: uws` refuses to start without it.

### HTTPS and HTTP/2

Most deployments leave TLS to a proxy or load balancer. To serve HTTPS from the
application itself, name the certificate:

```yaml
http:
  port: 8443
  tls:
    certFile: /etc/tls/tls.crt # with any intermediate certificates after it
    keyFile: /etc/tls/tls.key
```

- **HTTP/2** is offered next to HTTP/1.1, so a browser sends many requests, and
  keeps many event streams open, over one connection. `http2: false` turns it
  off. WebSockets connect over HTTP/1.1 on the same port.
- **Renewed certificates** are picked up without a restart: the server looks at
  the files every `reloadInterval` (1m) and uses new ones for new connections. If
  they can't be read, it logs a warning and keeps the last ones.
- **`transport: uws`** serves HTTPS over HTTP/1.1 only, and needs a restart for a
  renewed certificate.
- `port` serves HTTPS only; nothing redirects from HTTP. Turn on `hsts` once
  every visitor uses HTTPS.

On start, the server logs the settings that decide how exposed it is in one
`HTTP security settings` line, so a deploy with the wrong profile shows up in
its first log lines:

```json
{
  "msg": "HTTP security settings",
  "cors": ["https://app.example.com"],
  "corsCredentials": true,
  "corsOfRoutes": false,
  "docs": false,
  "auth": ["apiKey"],
  "tls": false,
  "trustProxy": 1,
  "securityHeaders": true,
  "hsts": "180d",
  "csp": false,
  "requestTimeout": "10s",
  "bodyLimit": "1mb",
  "rateLimit": "600/1m",
  "exposeInternalErrors": false,
  "errorStacks": false
}
```

`false` means off.
