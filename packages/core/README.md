# @tessellation/core

Dependency injection, configuration, lifecycle, logging, health probes,
metrics, tracing, HTTP clients, caches, topics, scheduled jobs and queues. Needs
Node.js 26 or later.

```sh
pnpm add @tessellation/core
```

```ts
const DatabaseConfig = defineConfig('database', z.object({ url: z.url() }));

function provideDatabase(): Provider[] {
  return [
    provideConfig(DatabaseConfig),
    onStart(async () => {
      await inject(Database).connect();
    }),
    readinessCheck('database', () => inject(Database).ping()),
  ];
}

await bootstrapApplication({
  providers: [provideHealthServer(), provideDatabase()],
});
```

## Dependency injection

Services are plain classes that get their dependencies with `inject()`. They
need no provider: the first `inject()` creates the one instance, in the root
injector.

```ts
class UserService {
  private readonly db = inject(Database);
}
```

Use an `InjectionToken` for values that are not classes:

```ts
const DATABASE_URL = new InjectionToken<string>('DATABASE_URL');
const CLOCK = new InjectionToken('CLOCK', { factory: () => () => Date.now() });
```

List providers to supply values, override defaults or scope a service to a
child injector. A later provider for a token replaces an earlier one.

```ts
provide(PORT, { useValue: 8080 });
provide(Clock, { useClass: SystemClock });
provide(PLUGINS, { useValue: auditPlugin, multi: true });
provide(Store, { useExisting: MemoryStore });
provide(Mailer, { useFactory: () => new Mailer(inject(SMTP_URL)) });
```

An abstract class used as an interface is never created by mistake. Its
abstract members don't exist at runtime, so it has none, and `inject(Clock)`
without a provider fails with a message that says so. Classes with members
from a base class or only fields are created as usual. A class whose
constructor takes arguments must be listed in providers.

```ts
abstract class Clock {
  abstract now(): number;
}

providers: [provide(Clock, { useClass: SystemClock })];
```

### Definitions

`define*` functions create tokens for things the framework builds. One rule
says which need a provider: **anything with configuration is listed with its
`provide*` function**, which registers its config section so it is validated on
start and overrides what code gives it. Anything without configuration needs
nothing. Injecting a token that is missing its provider fails with a message
naming the `provide*` call.

| Definition                       | Provider                                 |
| -------------------------------- | ---------------------------------------- |
| `defineConfig('search', shape)`  | `provideConfig(Search, defaults)`        |
| `defineHttpClient('weather')`    | `provideHttpClient(Weather, defaults)`   |
| `defineDatabase('reporting')`    | `provideDatabase(Reporting, defaults)`   |
| `defineTopic('rides', options)`  | none                                     |
| `defineQueue('emails', options)` | none; the queues share `provideQueues()` |

`inject()` works in field initializers, constructors and provider factories,
and in everything the framework runs for you: route handlers, middleware,
lifecycle hooks, jobs, workers and health checks. The injection context
carries across `await`, so inject wherever it reads best. Code the framework
didn't start, such as a module-level timer, has no context; wrap it in
`runInInjectionContext(injector, fn)`. With `{ optional: true }` it returns
`undefined` when there is no provider; `self` and `skipSelf` say which injectors to
look in.

`injector.has(token)` says whether `inject()` would find a provider, without
creating anything. `injector.destroy()` releases what the injector created; see
[Lifecycle](#lifecycle).

### Missing providers

`inject()` in a handler runs when a request comes in, so a `provide*` function that
you forgot would show on the first request that needs it. The application looks for
those itself, right after it has started, and logs a warning for each:

```
Cache, used in src/notes/note-store.ts:12 and 2 other places, lacks a provider.
Add provideCache() to providers: it registers the "cache" section.
```

[`doctor`](#checks-before-production) reports the same as a problem, so CI stops
before a release does.

It reads your source from the entry file on, through the imports that the application
uses, and asks the injector about each token. It creates nothing, and takes a few
milliseconds. Routes with `providers` of their own are taken into account.

- **Where a provider may be missing on purpose**, say so with
  `inject(Cache, { optional: true })`.
- **What it can't see:** `injector.get()`, a token that is in a variable or isn't
  exported, modules loaded with `import()`, and installed packages other than
  Tessellation's. Once your code calls `Injector.create()`, tokens with a `provide()`
  anywhere are left out too. No warning is not a proof, so keep testing your routes.
- **In a bundle** it recognises only what comes from packages outside it, so run
  `doctor` on the source.
- **Tests:** `createTestApplication()` doesn't look, since a test may leave out what
  it doesn't use.

## Configuration

Files are read from `./config` (or `TESSELLATION_CONFIG_DIR`):
`application.<ext>`, then `application-<profile>.<ext>` for each profile in
`TESSELLATION_PROFILES`. YAML and JSON are built in; add formats with
`provideConfigFormat()`. The [configuration reference](../../docs/config-reference.md)
lists every setting of every package.

| Placeholder       | Value                   |
| ----------------- | ----------------------- |
| `${env:NAME}`     | environment variable    |
| `${file:path}`    | file contents (secrets) |
| `${a.b.c}`        | another config value    |
| `${...:-default}` | fallback when missing   |
| `${...:-}`        | may be left empty       |
| `$${`             | a literal `${`          |

```yaml
http:
  port: ${env:PORT:-8080}
database:
  url: postgres://${env:DB_HOST:-localhost}:5432/app
  password: ${file:/var/run/secrets/db/password}
```

A setting whose whole value is a placeholder ending in `:-}` may stay empty. If
it can't be empty, such as a number, a URL or a key with a pattern, it
then counts as not set: a value from a file or code beneath it applies, or its
default. `${env:NAME}` without `:-` stays strict, also when `NAME` is empty.

Each module defines its section and registers it with `provideConfig()`.
Every section is validated before startup, and all problems are reported
together in one `ConfigError`. A section that is missing or empty in every
file is validated as `{}`, so its defaults fill it in.

Define a section from its settings, with no other dependency. Defaults live
on the settings, settings with one are always present, and durations and
sizes accept text such as `5s` and `64kb`:

```ts
export const SearchConfig = defineConfig('search', {
  url: settings.string(/^https?:\/\//, 'an http(s) URL'),
  timeout: settings.duration().default('5s'),
  retries: settings.integer(0, 5).default(2),
  sampleRate: settings.number(0, 1).default(1),
  limits: settings.nested({ results: settings.integer(1, 100).default(20) }),
});
```

The bounds of `integer()` and `number()` can be left out. A setting without a
default is `undefined` when nothing sets it. Where the
application can't do without, end it with `.required()`: a missing value is
then a problem in the `ConfigError`, and the type has no `undefined`:

```ts
export const AuthConfig = defineConfig('auth', {
  issuer: settings.string().required(),
  audience: settings.string().required(),
});
```

Passwords, keys and connection strings belong in `settings.secret()`. It
parses to a `Secret`, which prints as `[Redacted]` in logs, JSON and
`console.log()`; call `reveal()` where the value is needed:

```ts
export const MailConfig = defineConfig('mail', {
  apiKey: settings.secret().required(),
});

new MailClient(inject(MailConfig).apiKey.reveal());
```

Every option in Tessellation that takes a time or a size, in config or in
code, accepts the same forms: a number of milliseconds or bytes, or text such
as `30s` or `64kb` (`settings.Duration` and `settings.Size`). Libraries
convert their own options with `settings.toMilliseconds()` and
`settings.toBytes()`, which name the option when a value is invalid.

Any synchronous [Standard Schema](https://standardschema.dev), such as Zod,
works too. Environment and file values are strings, so coerce them in the
schema (`z.coerce.number()`, `z.stringbool()`):

```ts
export const DatabaseConfig = defineConfig(
  'database',
  z.object({ url: z.url(), max: z.coerce.number().int().default(10) }),
);
```

Code can give a section values with `provideConfig(section, values)`. Those
are the lowest layer: files, placeholders and `provideConfigValues()` override
them key by key, and they are validated like any other value. Every
`provideX(settings)` in Tessellation works this way, so anything set in code
can still be changed by configuration.

```ts
provideConfig(SearchConfig, { timeout: '10s' });
provideHttp({ port: 3000 }); // http.port in a file still wins
```

In tests, `provideConfigValues({ ... })` supplies the whole configuration.

A library whose section is registered by its own `provideX()` says so in the
definition. Injecting the section without it then fails with "Add
provideSearch() to providers" rather than pointing at `provideConfig()`:

```ts
export const SearchConfig = defineConfig('search', shape, {
  registeredBy: 'provideSearch()',
});
```

### Changes without a restart

`provideConfigReload()` looks for changes in the config files, and in the files
that placeholders read, every 10 seconds. That works for mounted volumes too,
such as a Kubernetes `ConfigMap`:

```ts
providers: [provideConfigReload({ every: '30s' })];
```

`logging.level` and `logging.levels` then apply at once, to look into a running
application. For your own settings, `liveConfig()` reads the newest value, and
`onConfigChange()` runs when there is one:

```ts
class Uploads {
  private readonly config = liveConfig(UploadConfig);
  accepts = (size: number) => size <= this.config().maxSize;
}

onStart(() => {
  onConfigChange(PoolConfig, ({ size }) => inject(Pool).resize(size));
});
```

What `inject(UploadConfig)` returns never changes, and most settings of
Tessellation itself are read once: the log names the sections that need a restart.
A change is applied only if every section is valid. Otherwise the log says what is
wrong, once, and the application goes on as it was. To reload at a moment of your
choosing, call `inject(ConfigService).reload()`.

Core reads the `application`, `logging`, `otel` and `topics` sections in every
application. Each of the others, such as `cache`, `jobs` or `httpClients`, comes with
its `provide*` function; the [configuration reference](../../docs/config-reference.md)
says which.

`provideConfigOptions()` changes where all of this is read from: another `directory`,
`profiles` or `env`.

## Lifecycle

`defineApplication()` describes an application, and nothing starts:

```ts
// src/app.ts
export const app = defineApplication({
  name: 'orders',
  providers: [
    provideObservability(),
    provideDatabase({ tables: [orders] }),
    provideRoutes(orderRoutes),
    provideHttp(),
  ],
});
```

`bootstrapApplication(app)` starts it and stops it gracefully on SIGTERM or
SIGINT. `createApplication(app)` does the same without touching the process, and
[tests](#testing) start it with a configuration of their own.

`application.processes` runs the application in several processes that share its
ports, to use more than one CPU. See
[using every CPU](../../docs/deployment.md#using-every-cpu).

Work that starts with the application stops with it: an `onStart` hook
returns what undoes it. Start hooks run in provider order; their stop hooks run
in reverse, and only for hooks that finished starting, including when a later
one fails.

```ts
onStart(async () => {
  const server = inject(Server);
  await server.listen();
  return () => server.close();
});
```

A hook that waits for something else gets a `signal`, which aborts when the
application is stopped while it still starts. Pass it on, since the application
stops only once the hook has ended. Databases and Redis stop trying to connect by
themselves:

```ts
onStart(async ({ signal }) => {
  await retry(() => inject(Broker).connect(), { attempts: 100, signal });
});
```

Stopping happens in two steps:

1. Stop hooks run, so servers, workers and schedulers take no new work and
   finish what they have.
2. The injector is destroyed and releases resources: it disposes what it
   created (`Symbol.asyncDispose` / `Symbol.dispose`) and runs
   `inject(DestroyRef).onDestroy()` callbacks, newest first. Give a class you
   own `[Symbol.asyncDispose]()`; use `DestroyRef` for things you don't.

- `shutdownDelay` (default 0) waits before the stop hooks, so load balancers
  stop sending requests.
- `shutdownTimeout` (default 10s, 0 for none) bounds both steps.

The process ends when nothing in it is open any more, so close long-lived timers
and sockets of your own in a stop hook. If something still is 5 seconds after a
signal stopped the application, `bootstrapApplication()` logs a warning and exits.
On Node.js the warning says in `open` what kinds of things they are, such as
`Timeout` or `TCPSocketWrap`.

```yaml
application:
  name: orders # service.name in exported telemetry, and the title of the API's docs
  shutdownDelay: 5s
  shutdownTimeout: 20s
```

The `name` in `defineApplication()` is the default for `application.name`;
`OTEL_SERVICE_NAME` and config files override it.

## Commands

`provideCommand()` adds a task that runs with the application's providers, such
as seeding a database or a one-off backfill:

```ts
provideCommand({
  name: 'seed',
  description: 'Adds sample projects',
  options: { count: { type: 'string', default: '10' } },
  run: ({ values }) => inject(Projects).seed(Number(values.count)),
});
```

```sh
node src/main.ts run seed --count 3   # anywhere the application runs
tessellation run seed --count 3       # in development, with .env and the dev profile
node src/main.ts run                  # lists the commands
```

- **What starts:** the configuration, the database and other connections, and your
  start hooks. The application doesn't listen, answer probes, run scheduled jobs or
  take work from queues. Pass `{ commands: false }` to `onStart()` for a hook of
  yours that should not run either.
- **`start: false`** runs a command without starting anything, for one that needs
  no connection.
- **`options`** are those of Node's
  [`parseArgs`](https://nodejs.org/api/util.html#utilparseargsconfig), and type
  `values`. `usage: '<file>'` lets the command take other arguments, in `args`.
  `--help` shows both.
- **Exit codes:** 0 when the command ends, 1 when it throws, 2 for wrong arguments.
- **Stopping:** SIGINT and SIGTERM abort `signal`. The application stops when the
  command has finished, or exits after `application.shutdownTimeout`.

In a test, `runCommand(app, ['seed', '--count', '3'])` runs one and resolves to
its exit code.

Database packages add [`migrations` and `rollback`](../../docs/deployment.md#undo-a-migration),
and `provideHttp()` adds `openapi`. A command of yours with the name `migrations`,
`rollback` or `doctor` replaces that one.

### Checks before production

Every application has a `doctor` command, which looks for unsafe settings and
[missing providers](#missing-providers) without starting it. [`tessellation doctor`](../cli#tessellation-doctor) runs it,
and lists what it finds. `provideDoctorCheck()` adds a check:

```ts
provideDoctorCheck({
  name: 'payments',
  run: () =>
    inject(PaymentsConfig).sandbox
      ? [{ level: 'problem', message: 'Payments go to the sandbox.' }]
      : [],
});
```

A `problem` makes the command exit with 1, and `advice` doesn't. `fix` says what
to do. Set `connects: true` for a check that needs a connection: it runs only
with `--connect`. Start hooks have not run, so open what it needs in the check.

## Health probes

`provideHealthServer()` serves `/livez` and `/readyz` on port 8081. It starts
before everything else, wherever you list it, so probes answer during startup.
`provideObservability()` is the health server, [metrics](#metrics) and
[tracing](#tracing) in one.

```ts
readinessCheck('database', () => inject(Database).ping(), {
  timeout: '2s',
  cache: '1s',
});
```

`readinessCheck()` adds a check to `/readyz`, and `livenessCheck()` one to `/livez`.
An instance that isn't alive is restarted, so don't check a database or another
service there.

```yaml
health:
  port: 9000
  livenessPath: /health/live
  readinessPath: /health/ready
```

## Logging

```ts
const log = inject(Logger).child('database');
log.info('Connected', { host });
log.error('Query failed', error);
```

```yaml
logging:
  level: info
  format: auto # json, pretty, or auto: pretty on a terminal
  json: pino # or classic
  levels:
    database: debug
  redact:
    keys: [ssn, iban]
```

Sensitive fields (`authorization`, `password`, `token`, `jwt`, `databaseUrl`,
`dsn`, ...) are redacted, as are passwords in URLs within any message or value
(`postgres://app:[Redacted]@db/app`) and JWTs, and all of them within errors
and their causes. Provide `LOG_SINK` to send records elsewhere.

`withLogFields(fields, fn)` adds fields to every record logged inside `fn`, and
`addLogFields(fields)` to those that follow in it, once more is known.

JSON lines are the lines [pino](https://getpino.io) writes, so log pipelines,
dashboards and log-based metrics built for pino read them unchanged:

```json
{
  "level": 30,
  "time": 1767323045006,
  "pid": 7,
  "hostname": "web-1",
  "name": "database",
  "host": "db",
  "msg": "Connected"
}
```

Levels are pino's numbers (`trace` 10 to `fatal` 60), `time` is epoch
milliseconds, the logger name is `name`, and errors under `err` have `type`,
`message` and `stack`, as pino's serializer writes them. A field that would
overwrite one of these keys gets a `_` prefix. `json: classic` writes the
earlier shape instead: ISO `time`, level names and `logger`.

To send records through an application's existing pino logger, with its
level, hooks, serializers and transport, provide `pinoSink()`:

```ts
import { pino } from 'pino';

const logger = pino();
createApplication({
  providers: [provide(LOG_SINK, { useValue: pinoSink(logger) })],
});
```

Each tessellation logger becomes a pino child bound to its name. Pass
`pinoSink(logger, { nameKey: 'module' })` when the pino logger sets `name`
itself. Both levels apply: tessellation's `logging.level`, then pino's.

Once the `otel` section has an endpoint (see
[OpenTelemetry export](#opentelemetry-export)), records are also exported,
after redaction. Records logged in a span carry its trace and span ids, so a
failed request's trace links to its log lines. `otel.logs.level` exports only
records at or above it, while `LOG_SINK` still gets everything.

## Error reporting

`provideErrorReporting()` sends errors to [Sentry](https://sentry.io) or a
compatible service such as GlitchTip, without its SDK:

```yaml
errorReporting:
  dsn: ${env:SENTRY_DSN}
  environment: production
  release: ${env:GIT_SHA:-}
```

Everything logged at `error` or above is reported: requests that failed with a
5xx, failed jobs, uncaught errors, and what you log yourself. A report has the
error with its causes, the fields it was logged with, and up to `history` records
logged before it in the same request, all redacted like the logs.

To send errors elsewhere, or as well, pass `report`:

```ts
provideErrorReporting(
  {},
  {
    report: ({ record }) => inject(Pager).page(record.message),
    ignore: ({ record }) => record.logger === 'http-client',
  },
);
```

- Without a `dsn` or `report`, as in development, it does nothing.
- `maxPerMinute`, 60 by default, keeps an outage from using up your quota.
- A report that cannot be sent is a warning in the log. Those on their way are
  waited for on shutdown.

## Async context

An `AsyncContext` holds a value for everything that `run()` calls, across awaits,
without passing it along:

```ts
export const Tenant = new AsyncContext<{ id: string }>('tenant');

const resolveTenant: Middleware = (context, next) =>
  Tenant.run({ id: context.request.header('x-tenant') ?? 'default' }, next);

const tenantId = Tenant.require().id;
```

## Tenants

An application that serves several customers can keep track of whose data the
running code is for:

```ts
await withTenant(job.data.tenantId, async () => {
  currentTenant(); // the id
  await inject(Billing).run();
});
```

Tables with a [`scopedTo(tenantScope)`](../orm#rows-in-scope) column then only
show and store that tenant's rows, and log records have a `tenant` field. For
requests, [`tenancy()`](../http#tenants) does it. `acrossTenants(fn)` is for work
on all of them. Outside of both, `currentTenant()` and those tables throw.

## Translations

`defineMessages()` holds an application's text in each language. Placeholders
become parameters that the compiler checks:

```ts
const shop = defineMessages({
  locale: 'en',
  messages: {
    welcome: 'Welcome, {name}!',
    cart: {
      '=0': 'Your cart is empty',
      one: '{count} item, {total, number, ::currency/EUR}',
      other: '{count} items, {total, number, ::currency/EUR}',
    },
  },
  translations: {
    fr: {
      welcome: 'Bienvenue, {name} !',
      cart: {
        one: '{count} article, {total, number, ::currency/EUR}',
        other: '{count} articles, {total, number, ::currency/EUR}',
      },
    },
  },
});

shop.t('welcome', { name: 'Ada' });
await withLocale(
  { locale: 'fr', timeZone: 'Europe/Paris' },
  () => send(shop.t('cart', { count: 3, total: 24.5 })), // 3 articles, 24,50 €
);
```

- **The locale** is the one of the enclosing `withLocale()`. In HTTP,
  [`localized()`](../http#languages) sets it for each request; in a job or a mail,
  use the reader's own.
- **Formats** are those of ICU: `{n, number}` with the style `integer`, `percent` or
  `::currency/EUR`, and `{day, date}` or `{at, time}` with `short`, `medium`,
  `long` or `full`. Times are in UTC unless the locale has a `timeZone`.
- **Plural forms** follow the rules of each language, by the parameter `count`. A
  form that the language does not use is an error, as is an unknown parameter,
  when the messages are defined.
- **What isn't translated** is shown in the language without its region, then in the
  source language. `shop.missing()` lists it:

```ts
it('is translated', () => expect(shop.missing()).toEqual({}));
```

Messages from a JSON file work too, without the types of their parameters.

## Audit log

`audit()` records who did what, and to what:

```ts
await db.transaction(async () => {
  await db.from(orders).update({ id }, { status: 'refunded' });
  await audit('order.refunded', {
    target: { type: 'order', id },
    details: { amount },
  });
});
```

The actor is the request's principal, with `provideAuth()` from
`@tessellation/http`. Elsewhere, name one with
`withActor({ id: 'nightly-cleanup', kind: 'job' }, () => ...)`, or pass `actor`
to `audit()`, as at sign-in, when nobody is signed in yet. Entries also carry
the request's id.

Entries go to the application's log at info until `provideAudit()` gives them a
store. `auditStore()` from `@tessellation/orm` keeps them in a table, in the
same transaction as the change, so that neither is kept without the other.
`audit()` throws when an entry cannot be written.

## Feature flags

`defineFlags()` names the flags of an application and who each is on for:

```ts
export const flags = defineFlags({
  newCheckout: false,
  fastSearch: '20%', // of users
  assistant: { for: ['ada', 'grace'], share: '5%' }, // these, and 5% of the others
});

providers: [provideFlags(flags), provideConfigReload()];

if (flags.isOn('fastSearch')) {
  return searchFast(query);
}
```

The `flags` config section replaces these rules one by one, and with
`provideConfigReload()` it does so without a restart:

```yaml
flags:
  newCheckout: true
  fastSearch: 50%
```

- **Who is asking** is `currentActor()`: the signed-in user in HTTP, or whoever
  `withActor()` names. Pass an id to ask for something else, such as a tenant:
  `flags.isOn('fastSearch', tenant.id)`. With nobody signed in, only a flag that is
  on for everyone is on.
- **A share** always has the same users, on every server, and keeps them as it
  grows. Each flag has its own.
- **Names are checked** by the compiler in code and on start in the config, so a
  flag that was removed can't linger in either.
- `flags.all()` has all of them for one user, for a web page.

In a test, set them with `config: { flags: { newCheckout: true } }`.

## Encryption and tokens

`Encryption` keeps text secret in a database or a message, and signs text that
stays readable. Add `provideEncryption()` and at least one key:

```yaml
encryption:
  keys: # from: openssl rand -base64 32
    - ${env:ENCRYPTION_KEY}
```

```ts
const encryption = inject(Encryption);
const stored = encryption.encrypt(taxNumber, 'customers.taxNumber');
encryption.decrypt(stored, 'customers.taxNumber');
```

- The second argument is the purpose. Text encrypted for one can't be read for
  another, so a value copied into a different column is refused.
- Anything altered throws a `DecryptionError`.
- To change the key, put the new one first and keep the old one after it. New
  text uses the first key, and all of them read. `isCurrent()` tells which
  texts still need the old one: encrypt those again before you remove it.
- `createTestApplication()` supplies a key.

`defineToken()` makes tokens for links that confirm an address, reset a
password or accept an invitation. A token holds its data, encrypted, so there
is nothing to store:

```ts
export const PasswordReset = defineToken<{ userId: string }>('password-reset', {
  expiresIn: '1h',
  boundTo: async ({ userId }) =>
    (await inject(Users).find(userId))?.passwordHash,
});

const token = await PasswordReset.create({ userId: user.id });
const data = await PasswordReset.read(token); // undefined when not valid
```

A token works any number of times until it expires, unless `boundTo` names
something that using it changes. Here the new password has another hash, so the
link works once, and a password changed elsewhere ends it too.

## Metrics

Record metrics on `inject(MetricsRegistry)` from anywhere. `provideMetrics()`
serves them in the Prometheus format on the health server and, when
configured, pushes them over OTLP. Without it they are recorded but not
served.

```ts
const sent = inject(MetricsRegistry).counter(
  'mails_sent_total',
  'Mails sent.',
  {
    labels: ['template'],
  },
);
sent.inc({ template });
```

```yaml
metrics:
  path: /metrics
  processMetrics: true
  defaultLabels: { service: orders }
```

A metric that is counted elsewhere, such as in the database, takes a `collect`
hook, which sets it just before each scrape and export. When several come from
one computation, update them together:

```ts
const metrics = inject(MetricsRegistry);
const settled = metrics.gauge('groups_settled', 'Settled groups.');
const owed = metrics.gauge('outstanding_amount', 'Money owed.', {
  labels: ['currency'],
});

metrics.collectTogether([settled, owed], async () => {
  const all = await inject(Balances).all();
  settled.set(all.filter((balance) => balance.settled).length);
  owed.reset();
  for (const { currency, amount } of totals(all)) {
    owed.set(amount, { currency });
  }
});
```

- It runs once, so the metrics agree with each other. If it throws, all of them
  are left out and a warning is logged.
- A metric keeps the series of every label value it was ever given. When values
  can disappear, as a currency can here, call `reset()` before setting the new
  ones. Do it after waiting for the data, so that no scrape finds it empty.
- To remove only the series of one thing that is gone, call `remove()` with its
  labels: `load.remove({ machine: 'a' })`. With some of the metric's labels, it
  removes every series that has them.

Once the `otel` section has an endpoint, every metric is also pushed over
OTLP, every `otel.metrics.interval` and once more on shutdown. Give a metric a
`unit` in the [UCUM](https://ucum.org) notation, such as `s`, `By` or
`{order}`, to export it too.

Counters and histograms are exported as totals since the start. A backend that
stores each point as a row, such as ClickHouse, is easier to query with
`otel.metrics.temporality: delta`: each export then has only what was added
since the last one that arrived, so a count is a sum. An export that fails is
made up for by the next. With deltas, histograms also have the exact `min` and
`max` of the period.

The process metrics have the names that Prometheus sets for client libraries,
such as `process_cpu_seconds_total` and `process_resident_memory_bytes`.
`process_open_fds` and `process_max_fds` are there on Linux only, and
`nodejs_gc_duration_seconds` isn't on Bun, which doesn't report garbage
collections. Dashboards made for `prom-client` or `fastify-metrics` need these changes:

| There                                                | Here                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| `nodejs_eventloop_lag_p50_seconds`, `_p90_`, `_p99_` | `nodejs_eventloop_delay_seconds{quantile="0.5"}`, `0.9`, `0.99` |
| `nodejs_eventloop_lag_max_seconds`                   | `nodejs_eventloop_delay_seconds{quantile="1"}`                  |
| `status_code` on `http_request_duration_seconds`     | `status`                                                        |

## Tracing

`provideTracing()` turns on W3C Trace Context tracing for HTTP requests, jobs
and queries, and adds `traceId` and `spanId` to logs. `inject(Tracer)` works
without it: its spans are then no-ops, and `Tracer.enabled` is false.

```ts
await inject(Tracer).span('price order', async (span) => {
  const rates = await fetch(ratesUrl, { headers: traceHeaders() });
  return price(lines, await rates.json());
});
```

```yaml
tracing:
  sampleRate: 0.1
  ignore: [/wp-admin/*] # paths whose requests are not traced
  ignoreUserAgents: [kube-probe] # clients whose requests are not traced
```

Once the `otel` section has an endpoint, sampled spans are exported over OTLP.

Some work isn't worth a trace each time, such as a query that polls a table.
Spans made in `untraced()` are not exported, and services called from it are
told not to record the trace either:

```ts
await untraced(async () => inject(Outbox).sendPending());
```

The `collect` hooks of metrics run like that. In HTTP, `trace: false` does it
for a [route or a group](../http#tracing), and for a [job](#scheduled-jobs). Logs
keep their `traceId`, and the development dashboard still shows these spans.

## OpenTelemetry export

Logs, metrics and traces go to one OTLP/HTTP collector, configured once in
the `otel` section. Nothing is exported until an endpoint is set. Every
exported resource carries `service.name` from `application.name`.

```yaml
otel:
  endpoint: http://otel-collector:4318 # signals post to /v1/logs, /v1/metrics, /v1/traces
  headers: { x-api-key: '${env:OTEL_API_KEY}' }
  resource: { deployment.environment: prod }
  logs: { level: warn } # or exporter: none
  metrics: { interval: 30s }
  traces: { endpoint: http://tempo:4318/v1/traces } # a signal's own URL
```

The standard environment variables give the defaults, so an application runs
unchanged under an OpenTelemetry operator. Config files override them.

| Variable                                            | Setting                    |
| --------------------------------------------------- | -------------------------- |
| `OTEL_SERVICE_NAME`                                 | `application.name`         |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                       | `otel.endpoint`            |
| `OTEL_EXPORTER_OTLP_HEADERS`                        | `otel.headers`             |
| `OTEL_RESOURCE_ATTRIBUTES`                          | `otel.resource`            |
| `OTEL_EXPORTER_OTLP_{LOGS,METRICS,TRACES}_ENDPOINT` | `otel.<signal>.endpoint`   |
| `OTEL_{LOGS,METRICS,TRACES}_EXPORTER`               | `otel.<signal>.exporter`   |
| `OTEL_METRIC_EXPORT_INTERVAL`                       | `otel.metrics.interval`    |
| `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` | `otel.metrics.temporality` |

## Profiling

`recordCpuProfile()` records what a running application spends its time on, and
`recordHeapProfile()` what allocates the memory it keeps:

```ts
r.post('/admin/profile', {
  middleware: [requireRoles('admin')],
  handler: async ({ signal }) =>
    reply(
      200,
      JSON.stringify(await recordCpuProfile({ duration: '20s', signal })),
      {
        'content-disposition': 'attachment; filename="app.cpuprofile"',
      },
    ),
});
```

Open the `.cpuprofile` or `.heapprofile` file in Chrome DevTools or VS Code.
Recording costs a few percent of the speed, so it can be done in production. The
[dashboard](../http#development-dashboard) records and shows them in the browser.

## HTTP clients

```ts
export const Weather = defineHttpClient('weather');

provideHttpClient(Weather, {
  baseUrl: 'https://api.weather.example/v2',
  timeout: '5s',
});

const forecast = await inject(Weather).get('/forecast', {
  query: { city },
  schema: Forecast,
});
await inject(Weather).post('/alerts', { json: alert, signal });
const events = await inject(Weather).request('/stream');
```

`get`, `post`, `put`, `patch` and `delete` send `json` and read JSON, checked
against `schema` (any Standard Schema). To send a form instead, pass
`body: new URLSearchParams({ ... })`, which sets the content type. `request()`
returns the `Response` as soon as its headers arrive, for streaming; the timeout
stops applying then.

- Each attempt has a `timeout` (default 10s) and its own client span, which
  the `traceparent` header continues.
- Failed `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` requests are retried
  `retries` times (default 2), with exponential backoff from `retryDelay`
  (200ms), after no response, a timeout, or a 408, 429, 500, 502, 503 or 504.
  A `POST` or `PATCH` is retried only with `idempotent: true`.
- A `Retry-After` is waited for up to `maxRetryDelay` (10s). A longer one means
  no retry at all, so raise it to `1m` or more for an API with a limit per
  minute. When such an API answers 429 without `Retry-After`, `rateLimitDelay`
  says how long to wait. Without it, the retries of a 429 are over within about
  a second, and count against the limit too.
- Failures throw `HttpClientError`, whose `kind` is `status`, `timeout`,
  `network`, `invalid_response`, `circuit_open` or `overloaded`. Its message names the
  client, method and URL, without the query string. An abort rejects with the
  signal's reason.
- `headers` can be a function, called before each attempt. They are sent only to
  the origin of `baseUrl`, so following a link or a redirect to another host does
  not leak a token. To pass on the token of the current request, see
  [authentication](../http#authentication).
- With `provideMetrics()`: `http_client_request_duration_seconds`, and
  `http_client_circuit_open` for clients with a circuit breaker and
  `http_client_waiting_requests` for those with a concurrency limit.

### Circuit breaker

```ts
provideHttpClient(Weather, {
  baseUrl: 'https://api.weather.example/v2',
  circuitBreaker: { failures: 5, resetAfter: '30s' },
});
```

- **Opening:** after `failures` failed attempts in a row (default 5), the
  circuit opens. Timeouts, network errors and 5xx responses count as failures,
  including a 5xx that `request()` returns with `throwOnError: false`. Any
  other answer resets the count, and a caller's abort doesn't count.
- **While open:** requests fail at once with `kind: 'circuit_open'`. Its
  `retryAfter` says how long until a request is let through. Retries stop once
  the circuit opens, and the client throws the error it got.
- **Probing:** after `resetAfter` (default 30s), one request goes through and
  others are refused while it runs. Success closes the circuit; failure opens
  it for another `resetAfter`.
- **Logs:** opening logs a warning and closing logs an info line.
- **Scope:** each client has one breaker, whatever host a request goes to.

### Concurrency limit

```ts
provideHttpClient(Weather, {
  baseUrl: 'https://api.weather.example/v2',
  concurrency: { max: 20 },
});
```

At most `max` requests are out at once, so a burst here doesn't overwhelm the
service or go past what it allows. The rest wait, first come, first served.

- **Waiting:** a request waits up to `queueTimeout` (default 30s), which is
  separate from `timeout`. After that, or at once when `queue` requests (default 1000) are already waiting, it fails with `kind: 'overloaded'`. An abort ends the
  wait too.
- **What counts:** each attempt, until its body is read. With `request()` it
  counts until the headers arrive, however long the body is streamed. The pause
  before a retry doesn't count.
- **With a circuit breaker:** requests don't wait while the circuit is open; they
  fail at once.
- **Scope:** each client in each process has its own limit. With three instances
  of four processes, `max: 20` allows 240 in all.

The options given to `provideHttpClient()` are defaults for
`httpClients.<name>`, so they may contain placeholders, are validated on start,
and can be overridden there. Only `fetch`, a `headers` function and a time of
`Infinity` can't come from the configuration:

```yaml
httpClients:
  weather:
    baseUrl: ${env:WEATHER_URL}
    timeout: 10s
    retries: 3
    headers: { x-api-key: '${env:WEATHER_API_KEY}' }
    circuitBreaker: { failures: 5, resetAfter: 30s }
    concurrency: { max: 20, queue: 1000, queueTimeout: 30s }
```

`circuitBreaker` in the configuration turns the breaker on for a client
defined without one; `enabled: false` turns it off.

In tests, provide `FETCH` to answer for the upstream service:

```ts
provide(FETCH, { useValue: async () => Response.json({ temperature: 21 }) });
```

### URLs from users

When users choose a URL, such as for a webhook or an image to import, they could
name one inside your own network: a database, or the metadata service of your
cloud provider. `publicFetch()` is a `fetch` that connects only to the public
internet:

```ts
export const Imports = defineHttpClient('imports');

provideHttpClient(Imports, { fetch: publicFetch(), retries: 1 });

await inject(Imports).request(user.avatarUrl);
```

Others throw a `PrivateAddressError`. The address is checked as the connection
is made, so a name that later resolves to another address doesn't get around
it, and every redirect is checked too. `publicFetch({ allow: ['10.1.0.0/16'] })`
makes an exception. It connects directly and ignores proxy settings.

## Retries, limits and batches

`retry()` runs something again when it fails, with a growing pause between
attempts. An `HttpClient` does this by itself:

```ts
const page = await retry(({ signal }) => browser.open(url, { signal }), {
  attempts: 5,
  when: (error) => error instanceof ConnectionError,
});
```

`concurrently()` works on many items, a few at a time, and gives the results in
order. The items can be a stream, such as the rows of a table, which is then
read no faster than the work goes:

```ts
await concurrently(
  db.from(images).stream(),
  { limit: 4 },
  (image, { signal }) => inject(Thumbnails).make(image, { signal }),
);
```

A `Loader` turns many lookups into one. Code asks for one key at a time, and
the keys asked for in the same turn are loaded in a single call:

```ts
class UserLoader extends Loader<number, User> {
  constructor(db = inject(Database)) {
    super(async (ids) => {
      const found = await db.from(users).find({ where: { id: anyOf(ids) } });
      return new Map(found.map((user) => [user.id, user]));
    });
  }
}

const author = await inject(UserLoader).load(post.authorId);
```

It keeps what it loaded, so list it in the `providers` of a route group: each
request then has its own. For the relations of a table, `with` does the same
with less code.

## Interrupting work

Work often outlives the reason for it: the client left, the time is up. Put
`interruptible()` around it, and it ends when a signal aborts:

```ts
r.get('/reports/yearly', {
  handler: ({ signal }) =>
    interruptible(signal, () => inject(Reports).yearly()),
});
```

`Reports` needs no change. What it calls, however deep, follows the signal and
is rejected with the signal's reason:

- queries of `@tessellation/postgres` and `@tessellation/oracle`, and waiting for
  a connection
- requests of an `HttpClient`, with their retries, `sendWebhook()` and
  `inject(WebPush).send()`
- files of `@tessellation/storage`, and sending mail with `@tessellation/mail`
- the pauses of `retry()`, and `concurrently()`, which starts no more items
- waiting for one of the `Locks`, and the `signal` that locked work gets
- tasks on `Threads`

A call that is given a `signal` of its own follows both. Give `currentSignal()`
to calls that aren't Tessellation's, and check it in long loops:

```ts
await fetch(url, { signal: currentSignal() });
```

Work can end between any two calls, so use it for what only reads, or what is
safe to leave half done. What has to finish once it started goes in
`uninterruptible()`:

```ts
await uninterruptible(async () => {
  const charge = await inject(Payments).charge(order);
  await inject(Orders).paid(order, charge);
});
```

Work that others wait for too isn't interrupted: a `getOrSet()` or a `Loader`
goes on loading, and only the caller stops waiting. A lock is always released.

## Topics

A topic delivers values to subscribers in this process as they are
published: live state for server-sent events and WebSockets, or changes one
service reacts to in another.

```ts
export const RideState = defineTopic<Ride, string>('ride-state', {
  replay: true,
  key: (ride) => ride.riderId,
});

inject(RideState).publish(ride);

const unsubscribe = inject(RideState).subscribe(show, { key: riderId });

for await (const ride of inject(RideState).watch({ key: riderId, signal })) {
  await save(ride);
}
```

- Delivery is synchronous, in subscription order. A subscriber that throws or
  rejects is logged; the others still get the value.
- A subscriber runs in the request or job that publishes, so there
  `principal()` and `currentTenant()` are the publisher's. One that is added for
  an event stream or a WebSocket runs for that client instead.
- With `replay`, the latest value per key is kept and given to each new
  subscriber first. `latest(key)` reads it and `forget(key)` drops it.
- `watch()` buffers up to `buffer` values (default 1000) for a slow consumer,
  then throws `TopicOverflowError`.
- With `provideMetrics()`: `topic_subscribers` and `topic_messages_total`.

By default a topic reaches the subscribers in its own process. Set
`topics.backend: redis` (from `provideBullMQ()` in `@tessellation/bullmq`) or
`postgres` (from `provideTopics()` in `@tessellation/postgres`) to
reach every replica too:

```yaml
topics:
  backend: redis
```

- Subscribers in the publishing process still get each value synchronously.
  Other replicas get it a moment later, through Redis pub/sub, and only once
  they have injected the topic. Delivery is best effort: a replica that is
  disconnected misses what was published meanwhile.
- Values cross as JSON. Give the topic `encode` and `decode` for anything
  else, such as dates.
- Each replica keeps its own `replay` values, from what it has received.

### Presence

A presence knows who is where: in a chat room, on a page, editing a document.

```ts
export const RoomPresence = definePresence<{ name: string }>('rooms', {
  grace: '5s',
});

const entry = inject(RoomPresence).join({
  key: 'lobby',
  id: user.id,
  value: { name: user.name },
});
inject(RoomPresence).members('lobby'); // [{ id, value: { name }, since }]
entry.update({ name: 'Ada (away)' });
entry.leave();
```

`subscribe(listener, { key })` gives everyone there, and then each change:

```ts
{ type: 'members', key: 'lobby', members: [{ id, value, since }] }
{ type: 'joined', key: 'lobby', member: { id, value, since } }
{ type: 'updated', key: 'lobby', member: { id, value, since } }
{ type: 'left', key: 'lobby', member: { id, value, since } }
```

- Someone who joins twice, such as in two tabs, is one member until both have
  left. The latest `value` is the one shown.
- `grace` keeps those who leave for a while, so that a reloaded page does not
  show as leaving and joining again.
- With a shared `topics.backend` it covers every instance. One that starts asks
  the others who is there, one that missed a message catches up within 10
  seconds, and those on one that crashed are gone within 45.
- WebSockets and event streams have a `join()` that leaves when the connection
  closes; see [`@tessellation/http`](../http#presence).

## Caching

`Cache` stores JSON values with a time to live. `getOrSet()` returns the
cached value or loads and caches it; concurrent calls for one key share a
single load, so a cold key does not stampede the database. Add
`provideCache()` to the providers to use it:

```ts
const cache = inject(Cache);

const project = await cache.getOrSet(`project:${id}`, () => projects.find(id), {
  ttl: '1m',
});
await cache.delete(`project:${id}`);
```

```yaml
cache:
  ttl: 5m # when no ttl is given
  maxEntries: 10000 # memory backend only
  maxSize: 100mb # memory backend only
  backend: memory # or redis, with provideRedis() from @tessellation/redis
```

`tags` files entries under names that one call can clear, and `staleFor` keeps
answering with an entry whose `ttl` has passed while one load in the
background replaces it, so no caller waits for a slow source again:

```ts
await cache.getOrSet(`invoice:${id}`, () => invoices.find(id), {
  ttl: '1m',
  staleFor: '10m',
  tags: [`customer:${customerId}`],
});
await cache.deleteByTag(`customer:${customerId}`);
```

If that load fails, a warning is logged and the old value is served until
`staleFor` has passed. `get()` never returns a stale value.

Values come back as copies, as JSON gives them, whether they were cached or not. So
a `Date` comes back as a string, and its type says so. `undefined` is never cached;
return `null` to cache a missing value. Reads and writes that fail in the backend log
a warning and fall through to `load`; `delete()` and `deleteByTag()` throw instead,
so a failed invalidation is not silent.

## Locks

`Locks` runs work that only one caller at a time may do, such as charging an
account or refreshing a token that works once:

```ts
await inject(Locks).run(`account:${id}`, async (signal) => {
  await payments.charge(id, { signal });
});
```

Add `provideLocks()`, and choose where locks live:

```yaml
locks:
  backend: redis # or postgres, oracle; memory, the default, covers one process
  ttl: 30s # how long others wait for the locks of an instance that died
  wait: 10s # how long run() waits before it throws a LockTimeoutError
```

- `redis` comes with `provideRedis()` from `@tessellation/redis`, and `postgres`
  and `oracle` with `provideLockTable()` from `@tessellation/postgres` or
  `@tessellation/oracle`.
- `tryRun()` doesn't wait: it resolves undefined when the lock is taken.
- A lock is renewed for as long as the work runs. If the instance loses it, such
  as after a long pause or without its connection, `signal` aborts. Others may
  then be at work already, so pass the signal on. For writes to one row of a
  database, `forUpdate` or a `version()` column is safer than a lock.
- A lock is not reentrant: taking it again inside the work waits for itself.

`provideLeaderTask()` keeps one thing running on one instance, and moves it to
another when that instance stops or dies:

```ts
provideLeaderTask({
  name: 'price-feed',
  run: ({ signal }) => inject(PriceFeed).follow({ signal }),
});
```

## Connections that drop

A WebSocket to another service, a device on a serial port or a child process can
end at any time. `provideConnection()` keeps one up for as long as the application
runs:

```ts
provideConnection({
  name: 'sensor-feed',
  silentAfter: '2m',
  run: async ({ signal, up, alive }) => {
    await using feed = await connect({ signal });
    up();
    for await (const message of feed) {
      alive();
      await inject(Readings).save(message);
    }
  },
});
```

- When `run` returns or throws, the connection has dropped, and it runs again. The
  wait before that grows from 1 second to 1 minute, and starts from the beginning
  once a connection was up for 30 seconds. `backoff: { from, to }` and
  `settledAfter` change this.
- Many connections die without an error. With `silentAfter`, one that calls
  neither `up()` nor `alive()` for that long counts as dropped.
- `signal` aborts when it was silent for too long, and when the application stops.
  Pass it on, or close what you opened when it aborts.
- `readiness: true` makes the application ready only while the connection is up.

`inject(Connections).status('sensor-feed')` says whether it is `connecting`, `up`,
`waiting` to try again, `stopping` or `stopped`, since when, and what went wrong
last. Without a name, it lists all of them. The metrics `connection_up` and
`connection_drops_total` have the name as `connection`. The log has a line when a
connection comes up and when it is lost, not for each attempt.

A connection can also come and go while the application runs, such as one for each
device that a user adds. `start()` takes the same options, and returns what stops
it:

```ts
const stop = inject(Connections).start({
  name: `device-${device.id}`,
  metricLabel: 'device',
  run: (connection) => inject(Devices).follow(device, connection),
});
```

- `stop()` resolves once `run` has ended, but you don't have to wait for it to use
  the name again. The new connection starts when the old one has ended.
- One that was stopped is forgotten after 5 minutes, with its metrics.
- `metricLabel` makes connections count together, so that each device doesn't add
  metrics of its own. `connection_up` is then how many of them are up.

Every instance keeps its own connection. For one that only a single instance may
have, see [`provideLeaderTask()`](#locks).

## Scheduled jobs

```ts
provideJob({
  name: 'purge-sessions',
  schedule: { cron: '0 * * * *' },
  timeout: '5m',
  run: ({ signal }) => inject(Sessions).purgeExpired({ signal }),
});
provideJob({
  name: 'weekly-digest',
  schedule: { cron: '0 9 * * mon', timezone: 'Europe/Paris' },
  run: () => inject(Digests).send(),
});
provideJob({ name: 'refresh', schedule: { every: '30s' }, run: refresh });
```

Runs of a job never overlap in one instance, and shutdown aborts and awaits
running jobs. `inject(Jobs).trigger(name)` runs one now, and `status()`
reports each job's last run.

A job that runs often makes many traces that nobody looks at. `trace: false`
leaves its runs out. `trace: 'failures'` exports the traces of the runs that
fail, as far as `tracing.sampleRate` lets them through, with the last 1,000
spans of each. Metrics and logs stay either way:

```ts
provideJob({
  name: 'scan',
  schedule: { every: '30s' },
  trace: 'failures',
  run: () => inject(Scanner).scan(),
});
```

Cron expressions follow the clocks of their time zone. With the `local`
backend, a job at a set hour that the clocks skip runs as soon as they have
gone forward, and one at an hour that happens twice runs the first time only.

`jobs.backend` decides where jobs run:

- `local` (the default) runs them on timers in every instance. A job with
  `exclusive: true` runs on one instance per occurrence through a `JOB_LOCK`,
  such as `provideJobLock()` from `@tessellation/postgres` or
  `@tessellation/oracle`.
- `bullmq`, from `provideBullMQ()`, runs each occurrence once across every
  instance. Use it when you run more than one replica and have Redis.

The code does not change between them.

```yaml
jobs:
  backend: bullmq
  enabled: ${env:RUN_JOBS:-true}
  timezone: America/New_York
  disabled: [purge-sessions]
  schedules: { report: '*/10 * * * *', refresh: 1m }
```

With `provideMetrics()`: `job_duration_seconds`, by job and outcome,
`job_runs_skipped_total` for runs left out because the last one was still going, and
`job_runs_locked_total` for those that another instance had taken.

## Work on other threads

JavaScript that computes for long, such as resizing an image or hashing a large
file, keeps the application from answering anything else. `Threads` runs it on
another thread:

```ts
// images.task.ts
export function resize(input: { image: Uint8Array; width: number }): Uint8Array { ... }
```

```ts
import type { resize } from './images.task.js';

export const resizeImage = defineThreadTask<typeof resize>(
  'resize',
  new URL('./images.task.js', import.meta.url),
);

providers: [provideThreads()];

const small = await inject(Threads).run(resizeImage, { image, width: 200 });
```

- The name is that of the exported function, which takes one argument. Input and
  result are copied, so they have to be plain data. `transfer` hands a buffer
  over instead of copying it.
- The function runs without the application: it can import what it needs, but
  not `inject()`, and logs go nowhere unless it writes them itself.
- `signal` and `timeout` end the task even in the middle of a loop, by ending
  its thread. The next task gets a new one.
- In a program compiled with Bun, name the task's file as another entry point:
  `bun compile src/main.ts src/images.task.ts`.
- There is a thread per core but one, started when needed and kept for
  `threads.idleTimeout`. More tasks wait their turn, up to `threads.queue`;
  after that `run()` throws a `ThreadsBusyError`.
- Queries and requests don't need this. They wait elsewhere already.

With `provideMetrics()`: `thread_task_duration_seconds` and
`thread_tasks_waiting`.

## Job queues

Background jobs that survive a restart, are retried when they fail, and need no
other service than the application's database. `provideQueues()` comes from
[`@tessellation/postgres`](../postgres#job-queues),
[`@tessellation/sqlite`](../sqlite#job-queues) or
[`@tessellation/oracle`](../oracle#job-queues), and nothing else depends on
which:

```ts
export const Receipts = defineQueue<{ orderId: string }>('receipts');

providers: [
  provideDatabase(),
  provideQueues(),
  provideWorker({
    queue: Receipts,
    run: ({ data, signal }) =>
      inject(Mailer).sendReceipt(data.orderId, { signal }),
    concurrency: 5,
  }),
];
```

A job added in a transaction is added when it commits, and not at all when it
rolls back. This makes the queue a transactional outbox: an order and its
receipt cannot come apart.

```ts
await db.transaction(async () => {
  await db.from(orders).insert(order);
  await inject(Receipts).add({ orderId: order.id });
});
```

The database keeps `data` as JSON, so a `Date` in it reaches the worker as a string,
and the type of `data` there says so. `add()` refuses what JSON can't hold, such as
bytes, a `Map` or a `bigint`.

`add(data, options)` returns the job's id. `addMany()` adds many in one query.

| Option          | Default | Meaning                                                                         |
| --------------- | ------- | ------------------------------------------------------------------------------- |
| `attempts`      | `5`     | Times to run the job before it fails for good                                   |
| `backoff`       | `5s`    | Pause before the second attempt; doubles before each later one, up to an hour   |
| `delay`/`runAt` |         | Run it later                                                                    |
| `priority`      | `0`     | Higher runs first; jobs with the same priority run in order                     |
| `key`           |         | Add it only when no unfinished job has this key; `add()` then returns undefined |
| `after`         |         | Run it once these jobs are done: see [below](#jobs-after-other-jobs)            |

`defineQueue(name, { attempts, backoff })` sets both for the whole queue.

### Workers

- `run` runs in the injection context, with the job's `data`, `id`, `attempt`
  (1 first) and a `signal`. Its logs and spans continue those of the code that
  added the job.
- Throw to fail the attempt; throw `UnrecoverableError` to skip retries.
- On shutdown the `signal` aborts and running jobs are awaited. A job that
  passes it on and stops goes back to the queue without using up an attempt.
- When an instance dies, others take its jobs back after `lockDuration`. A job
  can therefore run twice: make `run` safe to repeat, or, when all it does is
  write to the same database, set `transaction: true`. The job then runs in a
  transaction that also marks it done, so its writes happen exactly once.

### Jobs after other jobs

`after` names jobs, of any queue, that have to be done first. `results()` then
gives what they returned:

```ts
await db.transaction(async () => {
  const parts = await inject(Resizes).addMany(
    sizes.map((size) => ({ data: { image, size } })),
  );
  await inject(Publishes).add({ image }, { after: parts });
});

provideWorker({
  queue: Publishes,
  run: async ({ data, results }) => publish(data.image, await results()),
});
```

A chain is a job after a job after a job. When one fails for good, those after
it stay `waiting`: `retry()` it to go on, or `remove()` it, which removes them
too. Cleaning it up after `keepFailed` does the same.

### Jobs that take days

A job can record its steps, so that it goes on after the last one it finished
when it fails, when its instance dies, or after a long wait:

```ts
export const Trials = defineQueue<{ userId: string }>('trials');
export const Paid = defineJobEvent<{ plan: string }>('paid');

provideWorker({
  queue: Trials,
  run: async ({ data, step, sleep, waitFor }) => {
    await step('welcome', () => inject(Mailer).send(welcome(data.userId)));
    await sleep('trial', '14d');
    const payment = await waitFor(Paid, { timeout: '7d' });
    await step('finish', () =>
      inject(Users).setPlan(data.userId, payment?.plan ?? 'free'),
    );
  },
});

await inject(Trials).add({ userId }, { key: userId });
await inject(Trials).emit({ key: userId }, Paid, { plan: 'pro' });
```

- `step(name, run)` runs `run` once and returns its result, as JSON keeps it: a
  `Date` comes back as a string. A step that dies halfway runs again. When all it
  does is write to the same database, `{ transaction: true }` makes its writes
  happen exactly once.
- `sleep(name, until)` takes a duration or a `Date`, and `waitFor(event)` waits
  for `emit()`, with an optional `timeout` after which it returns undefined.
  Neither holds a worker or memory: the job is `delayed`, and starts again when
  it is time. Events that come early are kept.
- `attempts` counts from the last finished step.
- `emit()` and `cancel()` name a job by its id or its `key`. `steps(id)` lists
  what it did so far.

Each start runs the function from the top, and finished steps return what they
returned before. So:

- Do everything with an effect, or whose result can change, in a step: queries,
  requests, `new Date()`, `randomUUID()`.
- Give each step a name of its own, such as `` `resize ${size}` `` in a loop.
  Steps with the same name are told apart by their order.
- When you change a worker, jobs already under way run the new code with the
  steps they recorded. Rename a step to run it anew.
- Between steps, wait only for steps, sleeps and events. `Promise.all()` of
  several is fine.

### Looking after a queue

```ts
const queue = inject(Receipts);
await queue.counts(); // { waiting, ready, delayed, active, done, failed }
await queue.failed(); // the latest failures, with their errors
await queue.retry(id); // or retryFailed()
await queue.remove(id);
await queue.cancel(id); // fails it for good, also while it runs
await queue.get(id); // state, attempt, result, error
```

With `provideMetrics()`: `queue_job_duration_seconds` and
`queue_jobs`, by queue and state.

### Queue settings

| Setting        | Default | Meaning                                                       |
| -------------- | ------- | ------------------------------------------------------------- |
| `workers`      | `true`  | Run workers in this instance                                  |
| `notify`       | `true`  | With PostgreSQL, learn of new jobs at once instead of polling |
| `pollInterval` | `5s`    | How often an idle worker looks for jobs nothing announced     |
| `lockDuration` | `30s`   | How long before others take back the jobs of a dead instance  |
| `keepDone`     | `1d`    | How long to keep jobs that succeeded                          |
| `keepFailed`   | `30d`   | How long to keep jobs that failed for good                    |

They go under `queues`.

For queues in Redis, with rate limits and more, there is
[`@tessellation/bullmq`](../bullmq), which has a `defineQueue()` of its own.

## CSV

`readCsv()` reads text, or a file as it arrives, one row at a time. A schema
checks and converts the rows:

```ts
const Product = z.object({
  sku: z.string().min(1),
  price: z.coerce.number().positive(),
});

const problems: string[] = [];
for await (const product of readCsv(createReadStream('products.csv'), {
  schema: Product,
  invalid: (error) => problems.push(error.message), // Line 7: price: …
})) {
  await db.from(products).insert(product);
}
```

- The names of the columns come from the first row, or from `columns`.
  `separator: ';'` reads what Excel writes in much of Europe.
- Without `invalid` the first bad row throws a `CsvError`, which has the `line`
  and the `problem`. A file that cannot be read any further always does.
- In a route, read an [`upload()`](../http#forms-and-uploads) body with it.

`writeCsv()` turns objects into text to stream, with `columns` to choose, order
and name them. For files people open in a spreadsheet set `spreadsheet: true`: it
keeps Excel from garbling accents, and from running text that looks like a
formula. `csv()` in [`@tessellation/http`](../http#streaming-and-server-sent-events)
answers a request with it.

## Testing

`createTestApplication()` from `@tessellation/core/testing` starts an
application configured only by `config` (no files, profiles or environment)
and keeps its log records in `logs`. `get(token)` resolves from the
root injector. Packages add test defaults beneath `config`: the HTTP server
serves in memory and opens no port, and the health server listens on a free
port on `127.0.0.1`.

```ts
import { createTestApplication } from '@tessellation/core/testing';

it('reports projects', async () => {
  await using running = await createTestApplication({
    ...app,
    config: { postgres: { url } },
  });

  await running.get(Jobs).trigger('project-report');

  expect(running.logs).toContainEqual(
    expect.objectContaining({ message: 'Project report' }),
  );
});
```

## Building on core

`@tessellation/core/integration` exports what packages building on core need
and apps usually don't:

- `provideJobBackend()`, `provideQueueBackend()`, `provideTopicBackend()`,
  `provideCacheBackend()` and `provideLockBackend()`, with an interface for each, to
  keep jobs, queues, topics, caches and locks somewhere else
- `parseTraceparent()`, `formatTraceparent()` and `randomHex()`, for trace
  propagation
- `formatJson()` and `formatPretty()`, for log sinks
- `HEALTH_SERVER_ROUTES`, for endpoints on the health server
- the config tokens behind `provideConfig*()`
- `provideTestConfig()`, for section values that apply only in
  `createTestApplication()`
- `dependsOn(Search, SearchConfig)`, which says what a class, a token or a function
  can't do without, so that [the check for missing providers](#missing-providers)
  finds an application that forgot your `provideSearch()`
- `provideScopedProviders()`, for a package that makes child injectors, so that the
  check knows what is in them
- `provideRecorder()`, which receives every log record and finished span,
  sampled or not, for tools such as the
  [development dashboard](../http#development-dashboard)
- `OtlpExporter`
