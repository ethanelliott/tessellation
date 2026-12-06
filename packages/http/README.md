# @tessellation/http

A fast HTTP layer for Tessellation: typed nested routes, Standard Schema
validation, per-request dependency injection, OpenAPI 3.1 and Swagger UI.
It runs on uWebSockets.js (native, the fastest available) and falls back to
`node:http`, with identical behaviour on both.

```sh
pnpm add @tessellation/core @tessellation/http
```

Needs Node.js 26 or later.

```ts
import { inject } from '@tessellation/core';
import { created, notFound, provideHttp, routes } from '@tessellation/http';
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
    handler: async ({ body }) =>
      created(await inject(UserService).create(body)),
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
    r.group('/posts', (r) => [
      r.get('/:postId', {
        params: z.object({ postId: z.coerce.number().int() }),
        // params.userId and params.postId are both typed
        handler: ({ params }) =>
          inject(PostService).get(params.userId, params.postId),
      }),
    ]),
  ]),
]);

await bootstrapApplication({
  providers: [
    provideHealthServer(),
    provideHttp({ prefix: '/api', routes: [userRoutes] }),
  ],
});
```

## Routes

- `routes(path, [options], (r) => [...])` defines a tree. `r.get/post/put/patch/delete/options`
  add routes; `r.group(path, [options], (r) => [...])` nests; `r.include(tree)` adds
  a tree from another file.
- Path params are typed from the path (`/:id`, `/*rest`), or from a `params` schema,
  which validates (and can convert) them. A group's params, middleware,
  request-scoped providers and tags apply to everything inside it.
- `routes.withParams<{ userId: string }>()('/posts', ...)` defines a tree that needs
  params from where it is included; `include()` checks they are there.
- `query` and `body` schemas validate the request; every problem is reported
  in one 400 response. Any Standard Schema works. Bodies are JSON unless the
  route accepts [forms or uploads](#forms-and-uploads).
- Handlers run in the injection context, so they can `inject()` services before
  their first `await`. Return a value (200 JSON), `undefined` (204), a string
  (text), bytes, or a `Reply` from `created()`, `noContent()`, `redirect()`,
  `reply(status, body, headers)`, or [`stream()` and `sse()`](#streaming-and-server-sent-events).
- Throw `HttpError` (or `notFound()`, `badRequest()`, `unauthorized()`, ...) for
  error responses, from anywhere in the request. See [Errors](#errors).

## Errors

Anything thrown while handling a request, from a handler, middleware, a
service, a request-scoped provider or a WebSocket upgrade, is caught and
answered. Every error response has the same shape: RFC 9457 problem details
(`application/problem+json`), whoever produced it (your code, validation,
routing, rate limits, auth, timeouts).

```ts
throw notFound(`No order ${id}.`, { code: 'order_not_found' });
throw conflict('The order could not be placed.', {
  code: 'checkout_failed',
  cause: serviceUnavailable('The payment service is down.', { cause: error }),
});
```

```json
{
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "code": "checkout_failed",
  "detail": "The order could not be placed.",
  "instance": "/orders",
  "requestId": "0b5c9f5e-1c1e-4d2b-9f7e-2a8d3c4b5a6f",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "causes": [
    {
      "status": 503,
      "code": "service_unavailable",
      "detail": "The payment service is down."
    }
  ]
}
```

- `code` is stable and machine-readable; it defaults to the status in snake
  case (`not_found`). Framework errors have their own: `route_not_found`,
  `method_not_allowed`, `validation_failed` (with `issues`), `invalid_json`,
  `body_too_large`, `rate_limited`, `authentication_required`,
  `invalid_token`, `request_timeout`, `websocket_required`, `internal_error`.
- `details` adds members (`{ details: { field: 'email' } }`), `headers` adds
  response headers, and `type` sets the problem type URI.
- `causes` is the error's `cause` chain, outermost first. `HttpError` causes
  are listed; other errors are internal, so they are logged with the request
  id but left out of the response. `http.errors.exposeInternal: true` lists
  them too (class name and message), for development.
- Errors that are not `HttpError`s become a 500 with code `internal_error`,
  keeping the original as the cause in the logs. Error mappers turn your own
  error classes into `HttpError`s instead, wherever they are thrown:

```ts
provideErrorMappers(
  mapError(OrderNotFound, (error) =>
    notFound(`No order ${error.id}.`, { code: 'order_not_found' }),
  ),
  mapError(OutOfStock, (error) =>
    conflict(error.message, { code: 'out_of_stock' }),
  ),
);
```

- Server errors (5xx) are logged at error level with their whole chain;
  mapped client errors at debug level.
- Middleware sees errors as replies: `replyError(await next())` returns the
  `HttpError` behind an error reply.
- Should something fail outside the pipeline (a plugin or hook), the request
  is still answered with a 500 problem.
- OpenAPI documents the `ProblemDetails` schema as every operation's
  `default` response.

## Responses

With a `response` schema, only the properties it declares are sent, so fields a
handler returns by accident (a password hash, internal ids) never leak. V8's
`JSON.stringify` does the serializing: on Node 26 it beats any serializer
generated in JavaScript, and the projection costs about 5%.

## Forms and uploads

Routes take JSON bodies. To accept HTML forms or file uploads as well, list
the formats in `accepts`: `json`, `form` (`application/x-www-form-urlencoded`)
and `multipart` (`multipart/form-data`). The body is then validated as an
object of its fields: text fields are strings, uploaded files are standard
`File`s, and repeated fields become arrays.

```ts
r.post('/avatar', {
  accepts: ['multipart'],
  body: z.object({
    caption: z.string().max(200),
    image: z.file().mime(['image/png', 'image/jpeg']).max(2_000_000),
  }),
  handler: async ({ body }) => {
    await inject(Avatars).save(body.image.name, await body.image.bytes());
    return noContent();
  },
});
```

- Other content types get 415, naming the formats the route accepts, and a
  malformed form gets 400 (`invalid_form`).
- The whole body is read into memory first, within `http.bodyLimit` (1 MB by
  default). For large files, stream the body instead (below).
- OpenAPI lists every accepted format, and `z.file()` fields as binary.
- Browsers send forms to any site without a CORS preflight. A route that
  accepts `form` or `multipart` and authenticates with cookies needs CSRF
  protection (a token, or `SameSite=Strict` cookies); JSON-only routes do not.

### Streaming uploads

With `body: upload()`, the handler gets the body as it arrives instead of
reading it into memory, so files far larger than `http.bodyLimit` can go
straight to disk or object storage:

```ts
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

r.put('/files/:name', {
  middleware: [authenticated()],
  body: upload({ limit: '5gb', types: ['image/*', 'application/pdf'] }),
  handler: async ({ params, body, signal }) => {
    await pipeline(body, createWriteStream(`/data/${params.name}`), { signal });
    return noContent();
  },
});
```

- `body` is an `Upload`: an async iterable of byte chunks, with
  `contentType`, `length` (when declared) and `stream()` (a web
  `ReadableStream`, for `fetch()` and storage SDKs), `bytes()` and `text()`.
  It can be read once.
- Middleware runs before anything is read, so a request refused by
  authentication or a rate limit costs no upload.
- Reading from the connection pauses while the handler falls behind: a slow
  disk or storage service slows the client down instead of filling memory.
- `limit` defaults to `http.bodyLimit`. A declared `content-length` over it
  gets 413 before the handler runs; a chunked body fails with 413 once it
  passes it. Content types outside `types` get 415.
- A body the handler does not read to the end closes the connection after
  the response, rather than reading the rest.
- Uploads take time: `http.requestTimeout` covers the whole request, upload
  included, and on `node:http`, `http.receiveTimeout` (5 minutes by default,
  as in Node.js) limits how long the client may take to send it.
- OpenAPI documents the body as binary, under each accepted type.

## Streaming and server-sent events

`stream(source, options)` sends a body as it is produced, chunk by chunk:
`source` is any async iterable of strings or bytes (an async generator, a web
`ReadableStream`, a Node.js stream).

```ts
r.get('/export.csv', {
  handler: ({ signal }) => {
    const orders = inject(Orders); // inject before the stream starts
    return stream(orders.csvRows({ signal }), { contentType: 'text/csv' });
  },
});
```

`sse(source, options)` streams server-sent events for the browser's
`EventSource`, from an async iterable of events, or from a function that pushes
them and returns what to undo when the stream ends:

```ts
r.get('/orders/events', {
  middleware: [authenticated()],
  handler: () =>
    sse((events) =>
      inject(OrderEvents).subscribe((order) =>
        events.send({ event: 'order', id: String(order.version), data: order }),
      ),
    ),
});
```

An event has `data` (a string, or anything else as JSON), and optionally
`event`, `id` and `retry`. A reconnecting browser sends the last id it saw in
the `last-event-id` header.

- Slow clients hold the source back instead of filling memory: each chunk is
  written once the previous one is on its way. In the push form, a client more
  than `maxQueue` events behind (1000 by default) is disconnected.
- When the client goes away, the handler's `signal` is aborted, the source is
  stopped and the push form's cleanup runs.
- If the source fails part-way, the connection is closed, so the client sees
  an error rather than a body that looks complete. The failure is logged.
- Event streams send a comment every 15 seconds (`heartbeat`) so proxies keep
  the connection open, and set `x-accel-buffering: no` for nginx.
- Streamed responses are not compressed and get no ETag, and
  `http.requestTimeout` covers the handler, not the stream.
- On shutdown, event streams end at once (browsers reconnect to another
  instance); other streams count as in-flight requests and get the drain
  timeout to finish.
- `server.request()` collects a streamed body until it ends; `incomplete` is
  true if it failed part-way.

## Cookies

```ts
r.post('/login', {
  handler: async ({ body }) => {
    const session = await inject(Sessions).create(body);
    return ok({ user: session.userId }).cookie('sid', session.id, {
      maxAge: 7 * 24 * 3600_000,
    });
  },
}),
r.post('/logout', { handler: () => noContent().clearCookie('sid') }),
r.get('/me', { handler: ({ request }) => inject(Sessions).find(request.cookie('sid')) }),
```

- `reply.cookie(name, value, options)` adds a `Set-Cookie` header per cookie.
  Defaults are the safe ones: `HttpOnly`, `Secure` (browsers accept it on
  `http://localhost` too), `SameSite=Lax` and `Path=/`. Options: `maxAge`
  (milliseconds), `expires`, `path`, `domain`, `httpOnly`, `secure`,
  `sameSite` (`strict`, `lax`, `none`) and `partitioned`. Values are
  percent-encoded; names, paths, domains and combinations browsers reject
  (`SameSite=None` without `Secure`) throw.
- `reply.clearCookie(name, { path, domain })` deletes one.
- `request.cookies` and `request.cookie(name)` read the `cookie` header,
  decoded. `parseCookies()` and `serializeCookie()` are exported for other
  uses, and in-process test responses list them in `response.cookies`.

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
```

Middleware runs outermost first: `provideHttp({ middleware })`, then groups,
then the route. `next()` always resolves to a reply, including for errors
thrown further in. Return a reply without calling `next()` to answer early.

## Request-scoped providers

Providers listed on a route or group are created once per request, in a child
of the application injector, and disposed after the response. They can inject
`HttpRequest`. Routes without them pay nothing for the feature.

```ts
class CurrentUser {
  static readonly providedIn: ProvidedIn = null;
  readonly id = verifyToken(inject(HttpRequest).header('authorization'));
}

routes('/me', { providers: [CurrentUser] }, (r) => [
  r.get('/', {
    handler: () => inject(UserService).find(inject(CurrentUser).id),
  }),
]);
```

## OpenAPI and Swagger UI

Swagger UI is served at `/docs` and the OpenAPI 3.1 document at
`/docs/openapi.json`, generated from the route schemas and their `summary`,
`description`, `tags`, `operationId`, `deprecated` and `hidden` options. Named
schemas (Zod `.meta({ id })`) become `components.schemas`. The UI is bundled,
not loaded from a CDN.

Each operation also lists the errors it can return, all as problem details:
400 when it validates input, 413 and 415 when it takes a body, 401 and 403
from `authenticated()`, `requireRoles()` and `authorize()`, 429 (with its
`Retry-After` and `RateLimit-*` headers) from `rateLimit()` and
`http.rateLimit`, and `default` for anything else. Document what your own
middleware returns with `documentErrors()`:

```ts
export const requireTenant = (): Middleware =>
  documentErrors(
    async (context, next) => {
      await inject(Tenants).load(context.request.header('x-tenant'));
      return next();
    },
    { 404: 'The tenant does not exist.' },
  );
```

## Configuration

`provideHttp()` registers the `http` config section, which overrides the
options passed in code:

```yaml
http:
  port: ${env:PORT:-8080}
  host: 0.0.0.0
  transport: auto # uws | node | auto (uws when it loads)
  bodyLimit: 1mb
  accessLog: false
  trustProxy: 0
  keepAliveTimeout: 65s # node: longer than the load balancer's idle timeout
  headersTimeout: 66s # node
  receiveTimeout: 5m # node: the whole request, body included; 0 is off
  requestTimeout: 10s
  drainTimeout: 5s
  etag: false
  errors:
    exposeInternal: false # list internal causes in error responses (development only)
  docs:
    enabled: true
    path: /docs
    title: Users API
    version: 1.0.0
```

## Request ids and log correlation

Every request gets an id: the incoming `x-request-id` when it is valid,
otherwise a new UUID. It is returned in the same header, available as
`request.id`, and added to **every log line written while handling the
request**, including from services and after `await`s (via core's
`withLogFields`). Turn it off or rename the header with
`http.requestId: { enabled, header }`.

## Cancellation and timeouts

Handlers and middleware get a `signal` that is aborted when the client
disconnects or the request times out. Pass it on so abandoned work stops:

```ts
r.get('/report', {
  handler: ({ signal }) => inject(Reports).build({ signal }),
});
```

`http.requestTimeout: 10s` answers 503 after that long and aborts the signal
(`TimeoutError`); request-scoped providers are cleaned up once the handler
actually finishes. Off by default.

## Security headers

On by default, for every response that does not set them itself:
`x-content-type-options: nosniff`, `x-frame-options: DENY`,
`referrer-policy: no-referrer`, `cross-origin-opener-policy: same-origin`.

```yaml
http:
  securityHeaders:
    hsts: 180d # strict-transport-security, only when served over HTTPS
    contentSecurityPolicy: "default-src 'none'"
    frameOptions: SAMEORIGIN
    referrerPolicy: strict-origin-when-cross-origin
    # enabled: false
```

## Compression

Off by default, since an ingress often compresses. When enabled, JSON, text,
JavaScript, XML and SVG responses over the threshold are compressed with the
best encoding the client accepts. Byte bodies (such as the Swagger UI assets)
are compressed once and cached.

```yaml
http:
  compression:
    enabled: true
    threshold: 1kb
    encodings: [zstd, br, gzip] # most preferred first
```

## Rate limiting

A limit for every route from config, or per route with middleware:

```yaml
http:
  trustProxy: 1 # proxies in front (e.g. an ingress), so client IPs come from x-forwarded-for
  rateLimit:
    limit: 600
    window: 1m
    keyHeader: x-api-key # count per API key instead of per client IP
```

With `keyHeader`, requests without the header are still counted, per client
IP, so leaving it out does not bypass the limit.

```ts
r.post('/login', {
  middleware: [rateLimit({ limit: 5, window: 60_000, name: 'login' })],
  handler: ...,
});
```

Responses carry `ratelimit-limit`, `ratelimit-remaining` and
`ratelimit-reset`; over the limit the answer is 429 with `retry-after`.
Counts live in a `MemoryRateLimitStore` (per process, cleared on shutdown,
holding at most `maxKeys` clients: 100,000 by default);
provide `RATE_LIMIT_STORE` to share them, for example through Redis.

## Authentication

`provideAuth()` authenticates every request with the first strategy that
recognizes its credentials. Routes opt in to protection:

```ts
provideAuth(
  () => apiKeyAuth({ keys: inject(AuthConfig).apiKeys }), // factories can read config
  jwtAuth({ jwksUrl: 'https://id.example.com/.well-known/jwks.json', audience: 'api' }),
);

r.get('/me', { middleware: [authenticated()], handler: () => requirePrincipal() });
r.delete('/:id', { middleware: [requireRoles('admin')], handler: ... });
r.post('/:id/publish', { middleware: [authorize((p) => p.claims['plan'] === 'pro')], handler: ... });
```

- `apiKeyAuth`: keys by user (compared in constant time) or a lookup function.
- `jwtAuth`: HS*, RS*, PS*, ES* and EdDSA, with a secret, a public key or a
  JWKS URL; checks `exp`, `nbf`, `iss` and `aud`. Algorithms are tied to key
  types, and `none` is never accepted. JWKS keys are cached for `jwksMaxAge`
  (10 minutes), and a token with an unknown key id (a rotated key) fetches
  them again at most once per `jwksCooldown` (30 seconds). While the JWKS
  endpoint is down, cached keys keep working and fetches back off by the
  cooldown; with no usable key, requests get 503 rather than 401. HMAC secrets
  must be at least as long as the hash (32 bytes for HS256), and tokens with
  `crit` header extensions are refused.
- The principal (`{ id, strategy, roles, claims }`) is available anywhere in
  the request through `principal()` / `requirePrincipal()`, and request logs
  carry its id.
- Strategies' security schemes, and which routes need them, appear in OpenAPI.

Your own scheme plugs into the same pipeline by implementing `AuthStrategy`:

```ts
const sessionAuth: AuthStrategy = {
  name: 'session',
  scheme: { type: 'apiKey', in: 'cookie', name: 'sid' },
  async authenticate(request) {
    const sid = readCookie(request.header('cookie'), 'sid');
    if (sid === undefined) return undefined; // not ours: try the next strategy
    const session = await inject(Sessions).find(sid);
    if (session === undefined) throw unauthorized('Session expired.');
    return {
      id: session.userId,
      strategy: 'session',
      roles: session.roles,
      claims: {},
    };
  },
};
```

For other per-request state, use core's `AsyncContext` in middleware.

## ETags

Responses whose handlers set an `etag` header answer a matching
`If-None-Match` with 304. `http.etag: true` generates weak ETags for
successful GET responses (off by default, as it hashes every response).
Swagger UI assets always have ETags.

## Metrics

With `provideMetrics()` from core, every request is recorded in
`http_request_duration_seconds` by method, route pattern and status, and
`http_requests_in_flight` is reported.

## Testing

`HttpServer.request()` sends a request through the whole pipeline in
memory. With `http.transport: none`, no port is opened:

```ts
const app = createApplication({
  providers: [
    ...appProviders(),
    provideConfigValues({ http: { transport: 'none' } }),
  ],
});
await app.start();

const response = await app.injector.get(HttpServer).request({
  method: 'POST',
  path: '/api/projects',
  headers: { 'x-api-key': 'test-key' },
  body: { name: 'Launch' },
});
expect(response.status).toBe(201);
expect(response.json()).toMatchObject({ name: 'Launch' });
```

## WebSockets

```ts
r.websocket('/rooms/:room', {
  middleware: [authenticated()],
  upgrade: ({ params }) => ({ room: params.room, user: requirePrincipal().id }),
  open: (socket) => socket.subscribe(socket.data.room),
  message: (socket, text) =>
    socket.publish(socket.data.room, `${socket.data.user}: ${text}`),
  close: (socket, code) => {},
});

inject(HttpServer).publish('lobby', 'announcement'); // to every subscriber
```

The upgrade request goes through the normal pipeline (middleware, auth, rate
limits, validation, request ids), so it can be refused with any HTTP error;
`upgrade()` returns the connection's `data`. Handlers then run in the
upgrade's async context, so `requirePrincipal()`, your own `AsyncContext`s and
the request's log fields keep working for the life of the connection. Text
frames arrive as strings, binary frames as bytes. Plain requests get 426;
failing handlers close the socket with 1011; messages over
`http.websocket.maxPayload` close it with 1009; shutdown closes sockets with 1001. The route's request-scoped providers live until the connection closes.
Works on both transports (natively on uWebSockets.js, through `ws` on
`node:http`).

```yaml
http:
  websocket:
    maxPayload: 64kb
    idleTimeout: 2m
```

Clients are pinged while they are quiet, and a connection that answers
nothing for `idleTimeout` (a laptop gone to sleep, a dropped network) is
closed, so its `close` handler runs and its resources are freed. Browsers
answer pings on their own. `0` turns this off; uWebSockets.js rounds the
timeout to whole seconds, at least 8.

## Tracing

With core's `provideTracing()`, each request runs in a server span named after
its route pattern (`GET /orders/:id`), continuing an incoming `traceparent`,
with OpenTelemetry HTTP attributes.

## Middleware from other modules

A module can add global middleware without touching `provideHttp()`:

```ts
export function provideAuditLog(): Provider[] {
  return [provideHttpMiddleware(auditMiddleware)];
}
```

Global middleware runs in this order: the config rate limit, then module
middleware (in provider order), then `provideHttp({ middleware })`.

## Cost of the defaults

Request ids cost an `AsyncLocalStorage` scope and a UUID per request;
security headers, a few header writes. Measured in memory with
`benchmarks/http/engine.mjs`, the engine handles about 60% as many requests
with both on (the defaults) as with both off. Against raw uWebSockets.js over
the network, where the transport takes its share, the difference is smaller:
see `benchmarks/http` to measure on your hardware.

## CORS

CORS is off until origins are configured. It applies to every response,
including errors, and answers preflight requests for any route (with the
methods that path supports).

```yaml
http:
  cors:
    origins: https://app.example.com, https://*.preview.example.com # or a list, or *
    credentials: true # with *, the request's origin is echoed back
    exposedHeaders: [x-total-count]
    maxAge: 10m # how long browsers cache preflights
    # methods / allowedHeaders default to what the path supports / what is asked for
```

Lists also accept comma-separated text, so `origins: ${env:CORS_ORIGINS:-}`
works. Preflights from other origins get 403; other requests from them get
no CORS headers, so browsers block them.

## Shutdown

On shutdown the server stops accepting connections, lets in-flight requests
finish (answering with `connection: close`), then closes the remaining
connections. Requests still running after `http.drainTimeout` (5s by default)
have their `signal` aborted, and get a moment to stop. Server-sent event
streams end as soon as shutdown starts. Combine with
`application.shutdownDelay` on Kubernetes.

## Transports

- `uws`: uWebSockets.js, native networking and HTTP parsing. An optional
  dependency installed from a pinned GitHub release, since it is not on the
  npm registry; it ships binaries per platform and Node version. HTTP/1.1
  only.
- `node`: Node's `node:http`. No native code. Idle keep-alive connections
  stay open for `http.keepAliveTimeout` (65s by default, where Node.js
  defaults to 5s): behind a load balancer that reuses idle connections for
  up to 60s (such as AWS ALB), a shorter timeout causes intermittent 502s.

`auto` (the default) uses `uws` when it can be loaded and logs a warning when
it falls back to `node`. Benchmarks are in `benchmarks/http`.
