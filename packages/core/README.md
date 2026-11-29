# @tessellation/core

Dependency injection, application lifecycle and health probes for
Tessellation. No decorators, no `reflect-metadata`, no runtime dependencies.

```ts
await bootstrapApplication({
  providers: [
    provideHealthServer(), // /livez and /readyz on port 8081
    provideDatabase(process.env.DATABASE_URL),
  ],
});

function provideDatabase(url: string): Provider[] {
  return [
    provide(DATABASE_URL, { useValue: url }),
    onStart(() => inject(Database).connect()),
    readinessCheck('database', () => inject(Database).ping()),
  ];
}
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
child injector, such as per-request services.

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
disposed. Every cleanup runs even if some fail; failures are reported together
in an `AggregateError`.

## Application lifecycle

`bootstrapApplication()` creates the root injector, runs start hooks, and
stops gracefully on SIGTERM or SIGINT (a second signal exits immediately).
Use `createApplication()` for the same lifecycle without touching the process,
e.g. in tests.

- `onStart(fn)`: runs in provider order; the application is `running` once all
  have finished. If one throws, the application shuts down and `start()`
  rejects.
- `onShutdown(fn)`: runs in reverse provider order when stopping, before the
  injector is destroyed. Use it to stop taking work and drain. It also runs
  after a failed start, so it must cope with its start hook not having run.
- `shutdownTimeout` (default 10s) bounds `stop()`; `bootstrapApplication`
  exits with code 1 if it is exceeded.

States: `created` → `starting` → `running` → `stopping` → `stopped`, or
`failed` if startup threw.

## Health probes

| Probe     | Up when                                                          |
| --------- | ---------------------------------------------------------------- |
| Readiness | state is `running` and every `readinessCheck` passes             |
| Liveness  | state is not `stopped`/`failed` and every `livenessCheck` passes |

Readiness drops as soon as shutdown begins, so traffic stops before anything
is torn down; liveness stays up during startup and shutdown so they are not
interrupted. Checks pass unless they return `false`, throw, or exceed their
timeout (default 1s), and run in the injection context.

`provideHealthServer({ port, host, livenessPath, readinessPath })` serves the
probes (200 up / 503 down, JSON report) on a separate port. List it first so
probes answer during startup; it closes after shutdown hooks finish.
`HealthService` exposes the same reports for other servers to mount.

```yaml
livenessProbe:
  httpGet: { path: /livez, port: 8081 }
readinessProbe:
  httpGet: { path: /readyz, port: 8081 }
```
