# @tessellation/core

Dependency injection and application lifecycle for Tessellation. No
decorators, no `reflect-metadata`, no runtime dependencies.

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
flattened.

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
