# Deployment

How to package a Tessellation application, configure it per environment, and
run it behind a load balancer with probes, graceful shutdown and telemetry.
[`apps/example`](../apps/example) has a working
[Dockerfile](../apps/example/Dockerfile) and
[Kubernetes manifest](../apps/example/deploy/kubernetes.yaml).

## The image

[`tessellation new`](../packages/cli#tessellation-new) writes a Dockerfile like this
one, for your package manager.

Node 26 runs TypeScript directly, so the image holds the sources and the
production dependencies. There is no build step:

```dockerfile
FROM node:26-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:26-slim
ENV NODE_ENV=production \
    TESSELLATION_PROFILES=prod
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src src
COPY --chown=node:node config config
COPY --chown=node:node migrations migrations
USER node
EXPOSE 3000 8081
CMD ["node", "--enable-source-maps", "src/main.ts"]
```

- Run `node` directly, not `npm start`: `npm` does not pass `SIGTERM` on, so
  the app would not shut down gracefully.
- The packages are published as bundled files. With `--enable-source-maps`,
  stack traces show the source file and line instead, also in logs and in what
  [error reporting](../packages/core#error-reporting) sends. It costs about 10 ms
  and 10 MB of memory when the first error is created. Keep the `.js.map` files
  of `node_modules/@tessellation` in the image.
- Run as a user other than root, with a read-only root filesystem if the
  platform allows it. Mount a writable `/tmp` if anything needs one.
- [uWebSockets.js](../packages/http#the-faster-server) is a native module with a
  binary for each platform. Without it, or without one for the platform that the
  application runs on, the server falls back to `node:http` and logs a warning.
  `http.transport: uws` refuses to start instead, and `node` chooses `node:http`
  outright.
- With [`provideVite()`](../packages/http#web-apps-with-vite), run `vite build web` in
  a stage with the development dependencies, and copy `web/dist` from it.
- Leave the `*.spec.ts` files out of the image, or keep them: they are only
  run by the test runner.

## Configuration per environment

`config/application.yaml` holds what every environment shares, and each
profile's file what differs. `TESSELLATION_PROFILES=prod` merges
`application-prod.yaml` over it:

```yaml
# config/application-prod.yaml
application:
  shutdownDelay: 5s

logging:
  format: json

http:
  trustProxy: 1
  requestTimeout: 10s
  securityHeaders: { hsts: 180d }

postgres:
  url: ${file:/var/run/secrets/database/url}
```

- Values that differ per deployment, such as hosts, origins and ports, come
  from the environment with `${env:NAME:-default}`.
- Secrets come from files the platform mounts, with `${file:path}`. See
  [security](security.md#secrets).
- The whole configuration is checked when the app starts: a missing or
  invalid setting stops it, with every problem listed. A bad deploy fails at
  once instead of at the first request that needs the setting.

The [configuration reference](config-reference.md) lists every setting.

## Ports and probes

| Port   | Serves                          | Expose to             |
| ------ | ------------------------------- | --------------------- |
| `3000` | the API (`http.port`)           | the load balancer     |
| `8081` | `/livez`, `/readyz`, `/metrics` | probes and Prometheus |

- **Liveness** (`/livez`) is up while the process runs. Use it for the
  liveness probe, and for a startup probe that gives migrations time.
- **Readiness** (`/readyz`) is up once the app has started and its checks
  pass, such as `select 1` on the database. It turns down while load
  shedding and during shutdown.

```yaml
startupProbe:
  httpGet: { path: /livez, port: 8081 }
  periodSeconds: 2
  failureThreshold: 30
readinessProbe:
  httpGet: { path: /readyz, port: 8081 }
  periodSeconds: 5
livenessProbe:
  httpGet: { path: /livez, port: 8081 }
  periodSeconds: 10
```

## Graceful shutdown

On `SIGTERM` the application:

1. turns `/readyz` down,
2. waits `application.shutdownDelay`, so the load balancer stops sending
   requests,
3. stops accepting connections and waits up to `http.drainTimeout` (5s) for
   requests in flight, then aborts them,
4. runs stop hooks, closing database pools and workers, within
   `application.shutdownTimeout` (10s),
5. exits, at the latest 5 seconds later. A warning in the log then says that
   something, such as a timer or a socket of yours, was still open.

Set the platform's grace period above the sum, such as
`terminationGracePeriodSeconds: 30` for a 5s delay.

An application that is still starting stops trying to connect to its databases, or
waiting for another instance that is migrating, and stops what it has started so far.
Migrations that it has begun itself are finished first. Start hooks of yours that wait
for something need to [pass on their `signal`](../packages/core#lifecycle).

## Migrations

`provideDatabase()` applies pending migrations when the app starts, before
it is ready.

- With PostgreSQL and Oracle, a lock makes concurrent instances take turns. The first
  applies the migrations and the others find nothing left to do. A rolling
  deploy needs no separate migration step.
- Each migration runs in a transaction, so a failing one leaves nothing
  behind and the app fails to start. A migration that cannot run in one, such
  as `create index concurrently`, opts out with `export const transaction =
false`, or a leading `-- tessellation: no-transaction` line in a `.sql`
  file.
- Oracle commits at every statement that changes the schema, so there a
  migration that fails keeps what came before
  ([more](../packages/oracle#migrations)).
- During a rolling deploy, old and new versions run together. Make changes in
  steps that both can live with: add a column, deploy code that writes it,
  then deploy code that needs it.
- `tessellation db migrate` and `status` run the same migrations from a
  shell or a CI job, if you prefer to migrate before deploying.

### Undo a migration

An application with migrations has two [commands](../packages/core/README.md#commands)
for them, which need nothing but the image that serves:

```sh
node src/main.ts run migrations           # each one, and whether it is applied
node src/main.ts run rollback --steps 1   # runs the `down` of the last one
```

They don't start the application, so nothing that is pending is applied first.
With several databases, `--database reporting` picks one by its config section.

To go back to the previous version after a deploy went wrong:

1. Deploy the previous version. It starts with a warning about a migration that
   it doesn't know. With `checkSchema: fail` it may refuse the new columns: set
   it to `warn` for now.
2. Run `rollback` once with the image of the **new** version, which has the
   `down` step, such as in a Kubernetes `Job`.

In the other order, an instance of the new version that restarts in between
applies the migration again.

## One-off commands

The image that serves also runs the application's
[commands](../packages/core/README.md#commands), such as a backfill, with the
same configuration:

```sh
docker run --env-file prod.env my-app node src/main.ts run backfill
```

In Kubernetes, use a `Job` with `args: ['src/main.ts', 'run', 'backfill']`.

## Using every CPU

One Node.js process runs JavaScript on one CPU. To use more in one container
or on one server, let the application run several processes:

```yaml
application:
  processes: 4 # 0 runs one per CPU available
```

`bootstrapApplication()` then starts that many copies of the process and
supervises them:

- They share the HTTP port, on either transport. On Linux the kernel spreads
  connections between them.
- The first starts alone, so migrations run once and a bad configuration stops
  the instance as usual. One that exits later is replaced, after a delay that
  grows while it keeps failing.
- `SIGTERM` reaches all of them, each drains as described above, and the
  instance exits when the last has.
- The health server answers for all: ready while any process is, alive while
  every one is. `/metrics` has the series of each, labelled `process`.
- Topics reach subscribers in every process, and scheduled jobs of the `local`
  backend run in the first only.
- Code after `await bootstrapApplication()` runs in each process, but never in
  the supervising one.

Anything else kept in memory is per process, exactly as with several
instances, so the list below applies: **rate limits, caches, sessions, locks and
idempotency keys** need a shared store. Each process also has its own database pool, so
divide `postgres.max` by the number of processes.

On Kubernetes, more replicas with one CPU each do the same job and restart
independently. Prefer them unless memory or connections per pod are the limit.

## More than one instance

Some things are per process unless you share them:

- **Scheduled jobs** run in every instance. Give a job `exclusive: true` and
  a `JOB_LOCK` (`provideJobLock()` from `@tessellation/postgres` or
  `@tessellation/oracle`), or use
  `jobs.backend: bullmq`, to run each occurrence once.
- **Topics** reach subscribers in the same instance. `topics.backend: redis`
  (with `@tessellation/bullmq`) or `postgres` (with `provideTopics()` from
  `@tessellation/postgres`) reaches every replica, for WebSocket and
  server-sent-event fan-out.
- **Rate limits** count per instance. Share them with `RedisRateLimitStore`
  from `@tessellation/redis` as the `RATE_LIMIT_STORE`.
- **Caches** keep entries per instance. `cache.backend: redis`, with
  `provideRedis()` from `@tessellation/redis`, shares them.
- **Idempotency keys** are kept per instance, so a retry that reaches another
  replica runs again. Provide `RedisIdempotencyStore` as the
  `IDEMPOTENCY_STORE`.
- **Sessions** of `sessionAuth()` are lost on restart and not seen by other
  instances. Provide `RedisSessionStore` as the `SESSION_STORE`.
- **Locks** and `provideLeaderTask()` cover one process. Set `locks.backend` to
  `redis`, `postgres` or `oracle`: see [locks](../packages/core#locks).
- **State of your own in memory** is lost and not shared either. Keep it in the
  database.

Set `RUN_JOBS`-style switches (`jobs.enabled: ${env:RUN_JOBS:-true}`) to keep
jobs off in some deployments, such as one serving only the API.

## Logs, metrics and traces

- **Logs** go to stdout as JSON lines (`logging.format: json`, or `auto` off
  a terminal), one per record, with `requestId`, and `traceId` and `spanId`
  inside a span. The lines are in pino's format, so pipelines built for pino
  read them as they are. Let the platform collect stdout, or send records
  through an existing pino logger with `pinoSink()`.
- **Metrics** for Prometheus are at `:8081/metrics` with `provideMetrics()`:
  request durations by route and status, query durations, HTTP client calls,
  jobs and process metrics.
- **Traces, metrics and logs over OTLP**: set `OTEL_EXPORTER_OTLP_ENDPOINT`
  (or `otel.endpoint`) to a collector, and add `provideTracing()`. Requests,
  queries, client calls and jobs are traced, and incoming `traceparent`
  headers are continued. `tracing.sampleRate` keeps a fraction of traces.

To hear about errors, add
[`provideErrorReporting()`](../packages/core#error-reporting) with the DSN of a
Sentry project or a compatible service.

## Before the first deploy

Run [`tessellation doctor`](../packages/cli#tessellation-doctor), with
`--connect` where it reaches the database. It exits with 1 when it finds a
problem, so CI can run it too. Then:

- [ ] `TESSELLATION_PROFILES=prod` is set, and the production profile turns
      docs and internal error details off.
- [ ] Secrets come from mounted files.
- [ ] Probes point at port 8081, which is not public.
- [ ] `application.shutdownDelay` is set, and the grace period covers delay,
      drain and stop.
- [ ] Jobs that must run once have `exclusive: true` or the BullMQ backend.
- [ ] The [security checklist](security.md#checklist) is done.
