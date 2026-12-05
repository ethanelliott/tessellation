# @tessellation/core

Dependency injection, configuration, application lifecycle and health probes
for Tessellation. No decorators and no `reflect-metadata`; the only runtime
dependency is `yaml`.

```sh
pnpm add @tessellation/core
```

Needs Node.js 26 or later.

```ts
const DatabaseConfig = defineConfig(
  'database',
  z.object({
    url: z.url(),
    pool: z
      .object({ max: z.coerce.number().int().default(10) })
      .default({ max: 10 }),
  }),
);

function provideDatabase(): Provider[] {
  return [
    provideConfig(DatabaseConfig),
    onStart(() => inject(Database).connect()),
    readinessCheck('database', () => inject(Database).ping()),
  ];
}

await bootstrapApplication({
  providers: [provideHealthServer(), provideDatabase()],
});
```

## Services

A service is a plain class that gets its dependencies with `inject()`. Classes
are **provided in root by default**: the first `inject()` creates one instance
in the root injector, with no registration needed.

```ts
import { inject } from '@tessellation/core';

class Database {
  query(sql: string) {
    /* ... */
  }
}

class UserService {
  private readonly db = inject(Database);

  findAll() {
    return this.db.query('select * from users');
  }
}
```

## Tokens

Use an `InjectionToken` for values that are not classes. Give it a `factory`
to make it available by default, like a class.

```ts
const DATABASE_URL = new InjectionToken<string>('DATABASE_URL');
const CLOCK = new InjectionToken('CLOCK', { factory: () => () => Date.now() });
```

## Providers

List providers to supply values, override defaults, or scope a service to a
child injector. Group them in `provideX()` functions; nested arrays are
flattened. Prefer `provide()`, which type-checks the value against the token:

```ts
provide(PORT, { useValue: 8080 }); // provide(PORT, { useValue: '8080' }) does not compile
provide(Clock, { useClass: SystemClock });
provide(PLUGINS, { useValue: auditPlugin, multi: true }); // PLUGINS: InjectionToken<Plugin[]>
```

Plain provider objects work too:

```ts
function provideDatabase(url: string): Provider[] {
  return [{ provide: DATABASE_URL, useValue: url }];
}

const injector = Injector.create({
  providers: [
    provideDatabase('postgres://localhost/app'),
    { provide: Clock, useClass: SystemClock }, // implementation for an abstract class
    { provide: PLUGINS, useValue: auditPlugin, multi: true }, // collected into an array
    { provide: Store, useExisting: MemoryStore }, // alias
    { provide: Mailer, useFactory: () => new Mailer(inject(SMTP_URL)) },
  ],
});
```

A later provider for the same token replaces an earlier one, which makes test
overrides a matter of listing them last.

## Opting out of root

JavaScript cannot detect abstract classes at runtime, so an abstract class used
as an interface should opt out. Otherwise a missing provider would silently
create the abstract base. Do the same for services that must be scoped to a
child injector, such as per-request services. `providedIn` is not inherited:
each class declares its own.

```ts
abstract class Clock {
  static readonly providedIn: ProvidedIn = null;
  abstract now(): number;
}
```

Classes that take constructor arguments are never created automatically.

## Injection context

`inject()` works in class field initializers and constructors, provider
factories, and functions passed to `runInInjectionContext()`. It does not work
after an `await`. Options: `optional` (return `null` when missing), `self`, and
`skipSelf`.

## Cleanup

`injector.destroy()` (or `await using`) destroys child injectors first, then
disposes everything the injector created, newest first: instances with
`Symbol.dispose` / `Symbol.asyncDispose`, and callbacks registered with
`inject(DestroyRef).onDestroy()`. Values supplied with `useValue` are not
disposed, and an object is only ever disposed by the first injector that
created it, so a request-scoped factory returning an app singleton does not
dispose it. Every cleanup runs even if some fail; failures are reported together
in an `AggregateError`.

## Configuration

Configuration is read from files in `./config` (or `TESSELLATION_CONFIG_DIR`):
`application.<ext>`, then `application-<profile>.<ext>` for each profile in
`TESSELLATION_PROFILES` (comma-separated), each merged over the previous one.
Mappings merge; lists and other values are replaced. YAML (`.yaml`, `.yml`)
and JSON are built in; add other formats with `provideConfigFormat()`:

```ts
import { parse } from 'smol-toml';
provideConfigFormat({ extensions: ['.toml'], parse });
```

String values can contain placeholders:

| Placeholder       | Value                                                |
| ----------------- | ---------------------------------------------------- |
| `${env:NAME}`     | environment variable                                 |
| `${file:path}`    | file contents without the trailing newline (secrets) |
| `${a.b.c}`        | another config value (`${servers.0.host}` for lists) |
| `${...:-default}` | fallback when missing; may contain placeholders      |
| `$${`             | a literal `${`                                       |

```yaml
# config/application.yaml
http:
  port: ${env:PORT:-8080}
database:
  url: postgres://${env:DB_HOST:-localhost}:5432/app
  password: ${file:/var/run/secrets/db/password}
links:
  self: http://localhost:${http.port}
```

Environment and file values are always strings, so convert them in the
schema: `z.coerce.number()`, and `z.stringbool()` for booleans
(`z.coerce.boolean()` treats `"false"` as true). A reference that is the whole
value keeps the referenced value's type.

Each module defines the top-level section it reads with any
[Standard Schema](https://standardschema.dev) (Zod, Valibot, ArkType, ...) and
registers it with `provideConfig()`. Injecting the section returns only that
part of the configuration, validated and typed. Schemas must be synchronous.

Before any start hook runs, every registered section is validated and
top-level keys no section claims are rejected. All problems are reported in
one `ConfigError`:

```
Invalid configuration (profiles: prod):
  database.url  Invalid URL (config/application-prod.yaml)
  http.port     Invalid input: expected number, received NaN (config/application.yaml, env PORT)
  databse       Unknown config section. Did you mean "database"? (config/application.yaml)
```

In tests, `provideConfigValues({ ... })` supplies the whole configuration
without files; `provideConfigOptions()` sets the directory, profiles, values
and environment explicitly.

## Application lifecycle

`bootstrapApplication()` creates the root injector, runs start hooks, and
stops gracefully on SIGTERM or SIGINT (a second signal exits immediately).
An uncaught exception or unhandled rejection is logged as `fatal`, then the
application stops gracefully and the process exits with code 1, instead of
dying without logs or cleanup; a second one exits immediately. Pass
`handleUncaughtErrors: false` to leave those to Node.js.
Use `createApplication()` for the same lifecycle without touching the process,
e.g. in tests.

- `onStart(fn)`: runs in provider order; the application is `running` once all
  have finished. If one throws, the application shuts down and `start()`
  rejects.
- `onShutdown(fn)`: runs in reverse provider order when stopping, before the
  injector is destroyed. Use it to stop taking work and drain. It also runs
  after a failed start, so it must cope with its start hook not having run.
- `shutdownDelay` (default 0) keeps a running application not ready for a
  while before shutdown hooks run, so load balancers stop sending requests
  first. Set it to a few seconds on Kubernetes.
- `shutdownTimeout` (default 10s) bounds shutdown hooks and cleanup, not
  counting the delay; `bootstrapApplication` exits with code 1 if it is
  exceeded. Keep `terminationGracePeriodSeconds` above delay + timeout.

Both can be set in code (`ApplicationOptions`) or in the `application` config
section, which takes precedence. Durations are milliseconds or strings such as
`"500ms"`, `"5s"`, `"1m"`:

```yaml
application:
  shutdownDelay: 5s
  shutdownTimeout: 20s
```

States: `created` → `starting` → `running` → `stopping` → `stopped`, or
`failed` if the configuration was invalid or a start hook threw.

## Health probes

| Probe     | Up when                                                          |
| --------- | ---------------------------------------------------------------- |
| Readiness | state is `running` and every `readinessCheck` passes             |
| Liveness  | state is not `stopped`/`failed` and every `livenessCheck` passes |

Readiness drops as soon as shutdown begins, so traffic stops before anything
is torn down; liveness stays up during startup and shutdown so they are not
interrupted. Checks pass unless they return `false`, throw, or exceed their
timeout (default 1s), and run in the injection context.

Probes that arrive while a check runs share that run. With `cache`, results
(passed or failed) are reused for that long, so probes from several sources
(kubelet, load balancers, monitoring) do not each hit a dependency:

```ts
readinessCheck('database', () => inject(Database).ping(), {
  timeout: 2000,
  cache: 1000,
});
```

`provideHealthServer({ port, host, livenessPath, readinessPath })` serves the
probes (200 up / 503 down, JSON report) on a separate port (default 8081). The
`health` config section overrides those options. List it first so probes
answer during startup; it closes after shutdown hooks finish. `HealthService`
exposes the same reports for other servers to mount.

```yaml
health:
  port: 9000
  livenessPath: /health/live
  readinessPath: /health/ready
```

```yaml
livenessProbe:
  httpGet: { path: /livez, port: 8081 }
readinessProbe:
  httpGet: { path: /readyz, port: 8081 }
```

## Logging

`inject(Logger)` gives structured logging. Name loggers after the part of the
application doing the logging, and pass data as fields:

```ts
class Database {
  private readonly log = inject(Logger).child('database');

  async connect() {
    this.log.info('Connected', { host, poolSize });
    this.log.error('Query failed', error); // an Error is logged under `err`
  }
}
```

`child(name, bindings?)` appends to the name (`database.pool`) and adds
fields to every record; `child(bindings)` adds fields only. Levels are
`trace`, `debug`, `info`, `warn`, `error` and `fatal`.

```yaml
logging:
  level: info # default for every logger; `silent` disables
  format: auto # json | pretty | auto (pretty on a terminal, else json)
  levels:
    database: debug # also applies to database.pool, ...
  redact:
    keys: [ssn, iban] # in addition to the defaults
```

Values of sensitive fields are replaced with `[Redacted]` before records reach
the sink, at any depth of plain objects and arrays: `authorization`,
`cookie`, `set-cookie`, `password`, `secret`, `token`, `access_token`,
`api_key`, `x-api-key`, `session_id` and others (`DEFAULT_REDACTED_KEYS`).
Names are compared without case, `-` or `_`, so `apiKey` and `API_KEY`
match too. Turn it off with `logging.redact.enabled: false`.

Output goes to a `LogSink`. The default writes one line per record through
`console.log` (so test runners can attribute and silence it). Provide
`LOG_SINK` to send records elsewhere or to capture them in tests:

```ts
provide(LOG_SINK, { useValue: { write: (record) => records.push(record) } });
```

`formatJson` and `formatPretty` are exported for custom sinks. The
application logs its lifecycle (`Starting`, `Started`, `Stopping`, `Stopped`)
under `application`.

## Reserved config sections

Core uses the `application` and `logging` sections, `health` with
`provideHealthServer()`, `metrics` with `provideMetrics()`, `tracing` with
`provideTracing()` and `jobs` with `provideJob()`.

## Async context

`AsyncContext<T>` holds a value for everything that runs inside `run()`,
across awaits, without passing it around: the current tenant, user or
transaction. It is how the HTTP layer tracks the authenticated principal, and
how you build your own:

```ts
export const Tenant = new AsyncContext<{ id: string }>('tenant');

// HTTP middleware (or a job runner) sets it...
const resolveTenant: Middleware = (context, next) =>
  Tenant.run({ id: context.request.header('x-tenant') ?? 'default' }, next);

// ...and any code below reads it.
const tenantId = Tenant.require().id;
```

For logging, `withLogFields(fields, fn)` adds fields to every record logged
inside `fn`, and `addLogFields(fields)` adds to the current scope, so a value
found mid-request (such as the user) reaches every later log line.

## Metrics

`provideMetrics()` serves Prometheus metrics at `/metrics` on the health
server, with process metrics (CPU, memory, heap, event loop delay). Record
your own through the registry, which is provided in root:

```ts
class Mailer {
  private readonly sent = inject(MetricsRegistry).counter(
    'mails_sent_total',
    'Mails sent.',
    {
      labels: ['template'],
    },
  );

  send(template: string) {
    // ...
    this.sent.inc({ template });
  }
}
```

Counters, gauges and histograms (with `startTimer()`) take labels; a
`collect` hook updates a metric just before each scrape. With the HTTP
package, request durations are recorded automatically.

```yaml
metrics:
  path: /metrics
  processMetrics: true
  defaultLabels: { service: orders }
```

Modules can add their own endpoints to the health server with
`HEALTH_SERVER_ROUTES`, as metrics does.

## Tracing

`provideTracing()` turns on W3C Trace Context tracing. HTTP requests, jobs and
database queries create spans, incoming `traceparent` headers are continued,
and logs carry `traceId` and `spanId`. Create your own spans and propagate
the trace to other services:

```ts
const total = await inject(Tracer).span('price order', async (span) => {
  span.setAttribute('order.lines', lines.length);
  const rates = await fetch(ratesUrl, { headers: traceHeaders() });
  return price(lines, await rates.json());
});
```

Spans go to `SPAN_EXPORTERS`; set `tracing.otlp.url` to send them to an
OpenTelemetry collector (OTLP/HTTP, batched, flushed on shutdown), which can
forward to Jaeger, Tempo, Honeycomb and others. Without `provideTracing()`,
`Tracer.span()` just runs the function.

```yaml
tracing:
  serviceName: orders
  sampleRate: 0.1 # of new traces; continued traces follow the caller
  otlp:
    url: ${env:OTLP_TRACES_URL:-} # empty disables export
    headers: { x-honeycomb-team: ${file:/var/run/secrets/honeycomb} }
```

## Scheduled jobs

```ts
provideJob({
  name: 'purge-sessions',
  schedule: '0 * * * *', // cron, '30s', or { every: '30s' }
  timeout: '5m',
  run: async ({ signal }) => {
    const sessions = inject(Sessions); // before the first await
    await sessions.purgeExpired({ signal });
  },
});
```

- Cron expressions support lists, ranges, steps, names and `@hourly`-style
  macros, in UTC (or `jobs.timezone: local`).
- A string schedule is a duration only with a unit (`30s`, not `30`);
  anything else is parsed as cron.
- A run never overlaps the previous one; it is skipped and logged instead.
  Runs missed while the process was stalled are skipped, not replayed.
- Each run gets an `AbortSignal` (timeout or shutdown), runs in a log scope
  (`job`, `runId`), a span with tracing, and is measured with metrics.
- Shutdown aborts running jobs and waits for them.
- `Scheduler.trigger(name)` runs a job now; `Scheduler.status()` reports.
- Every instance runs every job. With `exclusive: true`, a job runs on one
  instance at a time, through a shared `JOB_LOCK` such as `provideJobLock()`
  from `@tessellation/postgres`. The lock is taken per scheduled time, so a
  cron job runs once per time across replicas; interval jobs keep their own
  timers on each instance and only stop overlapping. Instances that find the
  lock taken skip the run (`lastOutcome: 'skipped'`, and
  `job_runs_locked_total` with metrics).

```yaml
jobs:
  enabled: ${env:RUN_JOBS:-true} # e.g. false on replicas that should not run jobs
  disabled: [purge-sessions]
  schedules: { report: '*/10 * * * *' }
```
