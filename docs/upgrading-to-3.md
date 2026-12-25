# Upgrading from 2.4 to 3.0

Most changes fail loudly: TypeScript reports the renamed and removed APIs, and
the application refuses to start on a setting it no longer knows, naming it. So
start with the [changes that nothing reports](#changes-that-nothing-reports),
then upgrade the packages, fix what `tsc` finds with the tables below, and start
the application with each of its profiles.

- Your data needs no conversion. 3.0 reads the migrations and job locks that 2.4
  recorded. If you come from a version before 2.4, start 2.4 once first: it adds
  the checksums that 3.0 expects.
- Node.js 26 is still the oldest version supported.
- Upgrade all `@tessellation/*` packages together. They share one version.

## Changes that nothing reports

Check these by hand.

| Change                                                                                                            | To keep the old behaviour                                         |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Swagger UI and `openapi.json` are off                                                                             | `http.docs.enabled: true`                                         |
| Handlers get a 503 after 30 seconds. Routes that use `upload()` are not timed                                     | `http.requestTimeout: 0`, or a longer time                        |
| Browsers on other origins cannot open WebSockets, unless the origin is in `http.cors.origins`                     | List it in `http.websocket.origins`                               |
| `jwtAuth()` refuses tokens without `exp`                                                                          | `requireExpiration: false`                                        |
| `jwtAuth()` refuses RSA keys under 2048 bits, a `jwksUrl` without HTTPS, and keys that declare another algorithm  | None: change the key or the address                               |
| Fields that a `response` schema does not declare are left out in unions, records, tuples and nullable schemas too | Declare them, or use `z.looseObject()`                            |
| JSON logs have the shape that pino writes: `level` is a number, `time` is in milliseconds, `logger` is now `name` | `logging.json: classic`                                           |
| Passwords in URLs, and more fields such as `jwt` and `dsn`, are redacted in logs                                  | `logging.redact.enabled: false` turns all of it off               |
| `static providedIn = null` does nothing. A class without a provider is created in root, unless it has no members  | List the class in the `providers` of the application or the route |
| `db.one()` and `db.value()` throw when there is more than one row                                                 | `db.first()`                                                      |
| `rateLimit()` without a `name` counts each route separately                                                       | Give the routes the same `name`                                   |
| A reply is never changed in place: `reply.header()`, `cookie()` and `clearCookie()` return a new one              | Use what they return                                              |
| Database metrics have a `database` label                                                                          | Add it to the queries of your dashboards that need it             |
| A daily job at an hour that the clocks skip runs right after the change, and one at a repeated hour runs once     | Use UTC, which is the default                                     |
| `statementTimeout` does not apply to migrations                                                                   | `set local statement_timeout` in the migration                    |

## Configuration

| 2.4                                           | 3.0                                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `http.rateLimit: { limit, window }`           | `http.rateLimits.global: { limit, window }`                                                  |
| `http.rateLimit.keyHeader`                    | `rateLimit({ by: 'principal' })` on the routes. The global limit counts by IP address        |
| `tracing.serviceName`                         | `application.name`                                                                           |
| `tracing.otlp: { url, headers }`              | `otel: { endpoint, headers }`, or `otel.traces.endpoint` for the whole address of one signal |
| `jobs.timezone: local`                        | An IANA name, such as `Europe/Paris`                                                         |
| `http.cors` with origin `*` and `credentials` | List the origins. `http.cors.allowAnyOriginWithCredentials: true` accepts the risk           |

`otel.endpoint` is the address of the collector, such as
`http://collector:4318`; the path of each signal is added to it. An address that
ends in `/v1/traces` belongs in `otel.traces.endpoint`. With `otel.endpoint`,
logs and metrics are exported too. The standard `OTEL_*` variables work without
any configuration.

## Core

| 2.4                                                                           | 3.0                                                                                 |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `onStart(connect)`, `onShutdown(close)`                                       | `onStart(async () => { await connect(); return close; })`                           |
| `onStart(() => connect())`, with a promise                                    | `onStart(async () => { await connect(); })`                                         |
| `provideConfig(AConfig, BConfig)`                                             | `provideConfig(AConfig), provideConfig(BConfig)`                                    |
| `settings.schema({ … })`                                                      | `{ … }`, passed to `defineConfig()` as it is                                        |
| `settings.parseDuration()`, `settings.parseSize()`                            | `settings.toMilliseconds(value, name)`, `settings.toBytes(value, name)`. They throw |
| `provideJob({ schedule: '0 3 * * *' })`                                       | `provideJob({ schedule: { cron: '0 3 * * *' } })`                                   |
| `provideJob({ schedule: '30s' })`                                             | `provideJob({ schedule: { every: '30s' } })`                                        |
| `inject(Scheduler)`                                                           | `inject(Jobs)`                                                                      |
| `inject(METRICS, { optional: true })`                                         | `inject(MetricsRegistry)`                                                           |
| `inject(TRACING, …)`                                                          | `inject(Tracer).enabled`                                                            |
| `shutdownDelay` and `shutdownTimeout` in the options of `createApplication()` | `provideConfig(ApplicationConfig, { shutdownDelay: '5s' })`                         |
| `new Counter(name, help, …)` and other metrics                                | `new Counter(name, help, options)`                                                  |
| `app.injector.get(Service)`                                                   | `app.get(Service)`. The old way still works                                         |

A hook that `onStart()` returns runs only if its start hook had finished, so it no
longer has to cope with a start that failed halfway.

`shutdownTimeout: 0` means that there is no limit.

These moved to `@tessellation/core/integration`, for packages that extend the
framework: `formatJson`, `formatPretty`, `LOG_LEVELS`, `REDACTED`,
`DEFAULT_REDACTED_KEYS`, `DEFAULT_BUCKETS`, `registerProcessMetrics`,
`parseTraceparent`, `formatTraceparent`, `randomHex`, `OtlpExporter`,
`HEALTH_SERVER_ROUTES`, `HealthServerRoute`, `HealthServerResponse`,
`CONFIG_SECTIONS`, `CONFIG_FORMATS` and `CONFIG_OPTIONS`.

## HTTP

| 2.4                                                                  | 3.0                                                                        |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `provideHttp({ routes: [a, b], prefix })`                            | `provideRoutes(a, b), provideHttp({ prefix })`                             |
| `provideHttp({ middleware: [m] })`                                   | `provideHttpMiddleware(m)`, listed where it should run                     |
| `r.include(tree)`                                                    | `tree`                                                                     |
| `routes.withParams<{ id: string }>()('/tasks', …)`                   | `routes('/tasks', { parentParams: ['id'] }, …)`                            |
| `requirePrincipal()`                                                 | `principal()`                                                              |
| `principal()`                                                        | `principal({ optional: true })`                                            |
| `ok(body)`                                                           | `body`, or `reply(200, body)` to add headers or cookies                    |
| `accepted(body)`                                                     | `reply(202, body)`                                                         |
| `redirect(url)`                                                      | `redirect(url, 302)`                                                       |
| `new Reply(status, body, headers)`                                   | `new Reply(status, body, { headers })`                                     |
| `problem(status, detail)`, `errorReply(error)`                       | `throw new HttpError(status, detail)`                                      |
| `replyError(reply)`, `isProblem(reply)`                              | `reply.error`                                                              |
| `tooManyRequests()`, `serviceUnavailable()` and other rare factories | `new HttpError(429, …)`, `new HttpError(503, …)`                           |
| `request.query`, the text                                            | `request.queryString`                                                      |
| `rateLimit({ window: 60_000 })`                                      | Still works, and so does `window: '1m'`. This goes for every time and size |
| `import { type WebSocket }`                                          | `import { type WebSocketConnection }`                                      |
| `CorsPolicy`, `securityHeaders()`, `Compressor`                      | The `http` section of the configuration                                    |

A handler can return only the statuses that its route declares. With
`response: Item`, returning `created(item)` no longer compiles: declare
`response: { 201: Item }`.

`principal()` changed its meaning, and TypeScript does not point that out:
`principal()?.id` still compiles, but answers 401 when nobody is signed in. Add
`{ optional: true }` to each use before you rename `requirePrincipal()`.

### WebSockets

Sockets subscribe to typed topics instead of names:

```ts
// 2.4
r.websocket('/live', {
  open: (socket) => socket.subscribe(`project:${socket.data.projectId}`),
});
inject(HttpServer).publish(`project:${projectId}`, JSON.stringify(event));
```

```ts
// 3.0
export const ProjectEvents = defineTopic<ProjectEvent, string>(
  'project-events',
  { key: (event) => event.projectId },
);

r.websocket('/live', {
  open: (socket) =>
    socket.subscribe(inject(ProjectEvents), { key: socket.data.projectId }),
});
inject(ProjectEvents).publish(event);
```

`subscribe()` returns a function that ends the subscription. The socket that
publishes gets the message too, which `socket.publish()` left out.

## PostgreSQL

| 2.4                                | 3.0                                                   |
| ---------------------------------- | ----------------------------------------------------- |
| `db.migrationStatus('migrations')` | `db.migrationStatus()`. It uses `postgres.migrations` |
| `inject(PostgresConfig)`           | `inject(Database.config)`                             |
| `inject(Database.config).password` | A `Secret`: call `.reveal()`. The same goes for `url` |

## Tests

`HttpServer.request()` still works, but its `body` is text or bytes now, and an
object goes in `json`. `response.json()` returns `unknown`, or checks the body when
you give it a schema. Both have shorter forms:

```ts
import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';

await using app = await createTestApplication({ providers: appProviders() });
const client = testClient(app, { headers: { 'x-api-key': 'test-key' } });

const response = await client.post('/api/projects', { name: 'Launch' });
expect(response.status).toBe(201);
expect(await readJson(response, Project)).toMatchObject({ name: 'Launch' });
```

`createTestApplication()` reads no configuration files or environment variables,
opens no ports, and keeps the log records in `app.logs`.
