import { describe, expect, it, vi } from 'vitest';

import {
  CircularDependencyError,
  DestroyRef,
  inject,
  InjectionContextError,
  InjectionToken,
  Injector,
  InjectorDestroyedError,
  InvalidProviderError,
  NoProviderError,
  type Provider,
  runInInjectionContext,
} from '../../index.js';

const URL_TOKEN = new InjectionToken<string>('URL');

class Database {
  readonly url = inject(URL_TOKEN);
}

class UserService {
  readonly db = inject(Database);
}

describe('Injector', () => {
  describe('providers', () => {
    it('resolves a value provider', () => {
      const injector = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'postgres://db' }],
      });

      expect(injector.get(URL_TOKEN)).toBe('postgres://db');
    });

    it('resolves a class provider and its inject() dependencies', () => {
      const injector = Injector.create({
        providers: [
          { provide: URL_TOKEN, useValue: 'postgres://db' },
          Database,
          UserService,
        ],
      });

      const users = injector.get(UserService);

      expect(users).toBeInstanceOf(UserService);
      expect(users.db).toBe(injector.get(Database));
      expect(users.db.url).toBe('postgres://db');
    });

    it('resolves useClass, which lets an abstract class act as an interface', () => {
      abstract class Clock {
        abstract now(): number;
      }
      class FixedClock extends Clock {
        now(): number {
          return 42;
        }
      }

      const injector = Injector.create({
        providers: [{ provide: Clock, useClass: FixedClock }],
      });

      expect(injector.get(Clock)).toBeInstanceOf(FixedClock);
      expect(injector.get(Clock).now()).toBe(42);
    });

    it('runs factories in an injection context', () => {
      const GREETING = new InjectionToken<string>('GREETING');
      const injector = Injector.create({
        providers: [
          { provide: URL_TOKEN, useValue: 'world' },
          { provide: GREETING, useFactory: () => `hello ${inject(URL_TOKEN)}` },
        ],
      });

      expect(injector.get(GREETING)).toBe('hello world');
    });

    it('aliases a token with useExisting, sharing the same instance', () => {
      abstract class Store {}
      class MemoryStore extends Store {}

      const injector = Injector.create({
        providers: [MemoryStore, { provide: Store, useExisting: MemoryStore }],
      });

      expect(injector.get(Store)).toBe(injector.get(MemoryStore));
    });

    it('flattens nested provider arrays', () => {
      const provideDatabase = (url: string): Provider[] => [
        { provide: URL_TOKEN, useValue: url },
        [Database],
      ];

      const injector = Injector.create({
        providers: [provideDatabase('sqlite://memory'), UserService],
      });

      expect(injector.get(UserService).db.url).toBe('sqlite://memory');
    });

    it('lets a later provider override an earlier one', () => {
      const injector = Injector.create({
        providers: [
          { provide: URL_TOKEN, useValue: 'first' },
          { provide: URL_TOKEN, useValue: 'second' },
        ],
      });

      expect(injector.get(URL_TOKEN)).toBe('second');
    });

    it('collects multi providers into an array in registration order', () => {
      const PLUGINS = new InjectionToken<string[]>('PLUGINS');
      class Plugin {}

      const injector = Injector.create({
        providers: [
          { provide: URL_TOKEN, useValue: 'b' },
          { provide: PLUGINS, useValue: 'a', multi: true },
          {
            provide: PLUGINS,
            useFactory: () => inject(URL_TOKEN),
            multi: true,
          },
          { provide: PLUGINS, useClass: Plugin, multi: true },
        ],
      });

      const plugins = injector.get(PLUGINS);

      expect(plugins).toHaveLength(3);
      expect(plugins.slice(0, 2)).toEqual(['a', 'b']);
      expect(plugins[2]).toBeInstanceOf(Plugin);
      expect(injector.get(PLUGINS)).toBe(plugins);
    });
  });

  describe('instances', () => {
    it('creates one instance per injector', () => {
      const injector = Injector.create({
        providers: [Database, { provide: URL_TOKEN, useValue: '' }],
      });

      expect(injector.get(Database)).toBe(injector.get(Database));
    });

    it('creates instances lazily', () => {
      const created = vi.fn();
      class Lazy {
        constructor() {
          created();
        }
      }

      const injector = Injector.create({ providers: [Lazy] });
      expect(created).not.toHaveBeenCalled();

      injector.get(Lazy);
      injector.get(Lazy);
      expect(created).toHaveBeenCalledTimes(1);
    });

    it('retries creation after a factory throws', () => {
      let attempts = 0;
      const FLAKY = new InjectionToken<number>('FLAKY');
      const injector = Injector.create({
        providers: [
          {
            provide: FLAKY,
            useFactory: () => {
              attempts += 1;
              if (attempts === 1) {
                throw new Error('boom');
              }
              return attempts;
            },
          },
        ],
      });

      expect(() => injector.get(FLAKY)).toThrow('boom');
      expect(injector.get(FLAKY)).toBe(2);
    });

    it('provides itself as Injector and DestroyRef', () => {
      class NeedsInjector {
        readonly injector = inject(Injector);
        readonly destroyRef = inject(DestroyRef);
      }

      const injector = Injector.create({ providers: [NeedsInjector] });
      const instance = injector.get(NeedsInjector);

      expect(instance.injector).toBe(injector);
      expect(instance.destroyRef).toBe(injector);
    });
  });

  describe('errors', () => {
    it('throws NoProviderError with the resolution path', () => {
      const injector = Injector.create({ providers: [Database, UserService] });

      expect(() => injector.get(UserService)).toThrow(NoProviderError);
      expect(() => injector.get(UserService)).toThrow(
        'No provider for URL (resolving UserService -> Database -> URL)',
      );
    });

    it('returns null for a missing optional dependency', () => {
      class MaybeDb {
        readonly url = inject(URL_TOKEN, { optional: true });
      }

      const injector = Injector.create({ providers: [MaybeDb] });

      expect(injector.get(MaybeDb).url).toBeNull();
      expect(injector.get(URL_TOKEN, { optional: true })).toBeNull();
    });

    it('detects circular dependencies', () => {
      class A {
        readonly b: unknown = inject(B);
      }
      class B {
        readonly a = inject(A);
      }

      const injector = Injector.create({ providers: [A, B] });

      expect(() => injector.get(A)).toThrow(CircularDependencyError);
      expect(() => injector.get(A)).toThrow('Circular dependency: A -> B -> A');
    });

    it('detects a token aliased to itself', () => {
      const SELF = new InjectionToken<string>('SELF');
      const injector = Injector.create({
        providers: [{ provide: SELF, useExisting: SELF }],
      });

      expect(() => injector.get(SELF)).toThrow(
        'Circular dependency: SELF -> SELF',
      );
    });

    it('rejects a function passed where a class is expected', () => {
      function provideThing(): Provider[] {
        return [];
      }

      expect(() =>
        Injector.create({ providers: [provideThing as unknown as Provider] }),
      ).toThrow(
        '"provideThing" is a function, not a class. If it returns providers, call it: provideThing().',
      );
    });

    it('rejects malformed provider objects', () => {
      expect(() =>
        Injector.create({
          providers: [{ useValue: 1 } as unknown as Provider],
        }),
      ).toThrow(InvalidProviderError);
      expect(() =>
        Injector.create({
          providers: [{ provide: URL_TOKEN } as unknown as Provider],
        }),
      ).toThrow('must define useValue, useClass, useFactory or useExisting');
    });

    it('rejects mixing multi and non-multi providers for a token', () => {
      expect(() =>
        Injector.create({
          providers: [
            { provide: URL_TOKEN, useValue: 'a', multi: true },
            { provide: URL_TOKEN, useValue: 'b' },
          ],
        }),
      ).toThrow('URL mixes multi and non-multi providers.');
    });
  });

  describe('injection context', () => {
    it('throws when inject() is called outside a context', () => {
      expect(() => inject(URL_TOKEN)).toThrow(InjectionContextError);
    });

    it('runs a function in an injection context', () => {
      const injector = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'ctx' }],
      });

      expect(runInInjectionContext(injector, () => inject(URL_TOKEN))).toBe(
        'ctx',
      );
      expect(() => inject(URL_TOKEN)).toThrow(InjectionContextError);
    });

    it('restores the previous context after a factory throws', () => {
      class Broken {
        constructor() {
          throw new Error('broken');
        }
      }
      const injector = Injector.create({
        providers: [Broken, { provide: URL_TOKEN, useValue: 'still here' }],
      });

      runInInjectionContext(injector, () => {
        expect(() => inject(Broken)).toThrow('broken');
        expect(inject(URL_TOKEN)).toBe('still here');
      });
      expect(() => inject(URL_TOKEN)).toThrow(InjectionContextError);
    });

    it('keeps the context across awaits', async () => {
      const injector = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'x' }],
      });

      const result = runInInjectionContext(injector, async () => {
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 1));
        return inject(URL_TOKEN);
      });

      await expect(result).resolves.toBe('x');
      expect(() => inject(URL_TOKEN)).toThrow(InjectionContextError);
    });

    it('restores the outer context after a nested one, across awaits', async () => {
      const outer = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'outer' }],
      });
      const inner = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'inner' }],
      });

      const seen = await runInInjectionContext(outer, async () => {
        const nested = await runInInjectionContext(inner, async () => {
          await Promise.resolve();
          return inject(URL_TOKEN);
        });
        await Promise.resolve();
        return [nested, inject(URL_TOKEN)];
      });

      expect(seen).toEqual(['inner', 'outer']);
    });

    it("gives a service's async work the injector that created it", async () => {
      const ready = Promise.withResolvers<string>();
      class Warmup {
        constructor() {
          void this.warm();
        }

        private async warm(): Promise<void> {
          await Promise.resolve();
          ready.resolve(inject(URL_TOKEN));
        }
      }
      const parent = Injector.create({
        providers: [Warmup, { provide: URL_TOKEN, useValue: 'parent' }],
      });
      const child = Injector.create({
        parent,
        providers: [{ provide: URL_TOKEN, useValue: 'child' }],
      });

      runInInjectionContext(child, () => inject(Warmup));

      await expect(ready.promise).resolves.toBe('parent');
    });

    it('refuses late work once its injector is destroyed', async () => {
      const injector = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'x' }],
      });
      const gate = Promise.withResolvers<undefined>();

      const late = runInInjectionContext(injector, async () => {
        await gate.promise;
        return inject(URL_TOKEN);
      });
      await injector.destroy();
      gate.resolve(undefined);

      await expect(late).rejects.toThrow(InjectorDestroyedError);
    });
  });

  describe('hierarchy', () => {
    it('falls back to the parent for missing tokens', () => {
      const parent = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'parent' }, Database],
      });
      const child = Injector.create({ parent, providers: [UserService] });

      expect(child.get(UserService).db).toBe(parent.get(Database));
    });

    it('resolves a parent-provided service from the parent, ignoring child overrides', () => {
      const parent = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'parent' }, Database],
      });
      const child = Injector.create({
        parent,
        providers: [{ provide: URL_TOKEN, useValue: 'child' }],
      });

      expect(child.get(Database).url).toBe('parent');
      expect(child.get(URL_TOKEN)).toBe('child');
    });

    it('gives each child its own instance of a child-provided service', () => {
      const parent = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'p' }],
      });
      const a = Injector.create({ parent, providers: [Database] });
      const b = Injector.create({ parent, providers: [Database] });

      expect(a.get(Database)).not.toBe(b.get(Database));
    });

    it('supports self and skipSelf', () => {
      const parent = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'parent' }],
      });
      const child = Injector.create({
        parent,
        providers: [{ provide: URL_TOKEN, useValue: 'child' }],
      });
      const empty = Injector.create({ parent });

      expect(child.get(URL_TOKEN, { skipSelf: true })).toBe('parent');
      expect(child.get(URL_TOKEN, { self: true })).toBe('child');
      expect(empty.get(URL_TOKEN, { self: true, optional: true })).toBeNull();
      expect(() => empty.get(URL_TOKEN, { self: true })).toThrow(
        NoProviderError,
      );
    });
  });

  describe('provided in root', () => {
    it("creates classes with providedIn = 'root' in the root injector", () => {
      class Counter {
        static readonly providedIn = 'root';
        count = 0;
      }
      class UsesCounter {
        static readonly providedIn = 'root';
        readonly counter = inject(Counter);
      }

      const injector = Injector.create();

      expect(injector.get(UsesCounter).counter).toBe(injector.get(Counter));
    });

    it('creates root-provided classes in the root, even when requested from a child', () => {
      class Shared {
        static readonly providedIn = 'root';
      }
      const root = Injector.create();
      const a = Injector.create({ parent: root });
      const b = Injector.create({ parent: root });

      expect(a.get(Shared)).toBe(b.get(Shared));
      expect(a.get(Shared)).toBe(root.get(Shared));
    });

    it('resolves dependencies of root-provided classes from the root', () => {
      class NeedsUrl {
        static readonly providedIn = 'root';
        readonly url = inject(URL_TOKEN);
      }
      const root = Injector.create();
      const child = Injector.create({
        parent: root,
        providers: [{ provide: URL_TOKEN, useValue: 'child only' }],
      });

      expect(() => child.get(NeedsUrl)).toThrow(
        'No provider for URL (resolving NeedsUrl -> URL)',
      );
    });

    it('prefers an explicit provider anywhere in the chain', () => {
      class Service {
        static readonly providedIn = 'root';
      }
      class FakeService extends Service {}
      const root = Injector.create();
      const child = Injector.create({
        parent: root,
        providers: [{ provide: Service, useClass: FakeService }],
      });

      expect(child.get(Service)).toBeInstanceOf(FakeService);
      expect(root.get(Service)).not.toBeInstanceOf(FakeService);
    });

    it('gives separate root injectors separate instances', () => {
      class Service {
        static readonly providedIn = 'root';
      }

      expect(Injector.create().get(Service)).not.toBe(
        Injector.create().get(Service),
      );
    });

    it('does not create other classes, such as abstract ones', () => {
      abstract class Clock {
        abstract now(): number;
      }
      const injector = Injector.create();

      expect(() => injector.get(Clock)).toThrow(
        "No provider for Clock. List Clock in providers, or give it `static readonly providedIn = 'root'` to have the root injector create it on first use.",
      );
      expect(injector.get(Clock, { optional: true })).toBeNull();
    });

    it('creates a class listed in providers', () => {
      class Scoped {}
      const injector = Injector.create({ providers: [Scoped] });

      expect(injector.get(Scoped)).toBeInstanceOf(Scoped);
    });

    it('does not create classes that take constructor arguments', () => {
      class Legacy {
        static readonly providedIn = 'root';
        constructor(readonly value: string) {}
      }
      const injector = Injector.create();

      expect(() => injector.get(Legacy)).toThrow(
        'Legacy takes constructor arguments, so it cannot be created automatically.',
      );
    });

    it('uses an InjectionToken factory as a root default', () => {
      const GREETING = new InjectionToken('GREETING', {
        factory: () => `hello ${inject(URL_TOKEN)}`,
      });
      const root = Injector.create({
        providers: [{ provide: URL_TOKEN, useValue: 'world' }],
      });
      const child = Injector.create({ parent: root });

      expect(child.get(GREETING)).toBe('hello world');
      expect(child.get(GREETING)).toBe(root.get(GREETING));
    });

    it('lets a provider override an InjectionToken factory', () => {
      const GREETING = new InjectionToken('GREETING', {
        factory: () => 'default',
      });
      const injector = Injector.create({
        providers: [{ provide: GREETING, useValue: 'override' }],
      });

      expect(injector.get(GREETING)).toBe('override');
    });

    it('does not create root-provided tokens for skipSelf at the root', () => {
      class Service {
        static readonly providedIn = 'root';
      }
      const root = Injector.create();

      expect(root.get(Service, { skipSelf: true, optional: true })).toBeNull();
    });

    it('creates root-provided tokens for self only at the root', () => {
      class Service {
        static readonly providedIn = 'root';
      }
      const root = Injector.create();
      const child = Injector.create({ parent: root });

      expect(root.get(Service, { self: true })).toBeInstanceOf(Service);
      expect(child.get(Service, { self: true, optional: true })).toBeNull();
    });

    it('disposes root-provided instances when the root is destroyed', async () => {
      const dispose = vi.fn();
      class Resource {
        static readonly providedIn = 'root';
        [Symbol.dispose] = dispose;
      }
      const root = Injector.create();
      Injector.create({ parent: root }).get(Resource);

      await root.destroy();

      expect(dispose).toHaveBeenCalledTimes(1);
    });
  });

  describe('destroy', () => {
    it('disposes owned instances and runs callbacks in reverse creation order', async () => {
      const log: string[] = [];

      class Connection implements AsyncDisposable {
        [Symbol.asyncDispose](): Promise<void> {
          log.push('connection');
          return Promise.resolve();
        }
      }
      class Repository implements Disposable {
        readonly connection = inject(Connection);
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            log.push('repository callback');
          });
        }
        [Symbol.dispose](): void {
          log.push('repository');
        }
      }

      const injector = Injector.create({ providers: [Connection, Repository] });
      injector.get(Repository);
      await injector.destroy();

      expect(log).toEqual(['repository', 'repository callback', 'connection']);
    });

    it('disposes factory results but not useValue values or aliases twice', async () => {
      const disposed: string[] = [];
      const disposable = (name: string): Disposable => ({
        [Symbol.dispose]: () => disposed.push(name),
      });
      const VALUE = new InjectionToken<Disposable>('VALUE');
      const FACTORY = new InjectionToken<Disposable>('FACTORY');
      const ALIAS = new InjectionToken<Disposable>('ALIAS');

      const injector = Injector.create({
        providers: [
          { provide: VALUE, useValue: disposable('value') },
          { provide: FACTORY, useFactory: () => disposable('factory') },
          { provide: ALIAS, useExisting: FACTORY },
        ],
      });
      injector.get(VALUE);
      injector.get(ALIAS);
      await injector.destroy();

      expect(disposed).toEqual(['factory']);
    });

    it('does not dispose instances that were never created', async () => {
      const dispose = vi.fn();
      class Unused {
        [Symbol.dispose] = dispose;
      }

      await Injector.create({ providers: [Unused] }).destroy();

      expect(dispose).not.toHaveBeenCalled();
    });

    it('destroys children before the parent', async () => {
      const log: string[] = [];
      const parent = Injector.create();
      const child = Injector.create({ parent });
      parent.get(DestroyRef).onDestroy(() => {
        log.push('parent');
      });
      child.get(DestroyRef).onDestroy(() => {
        log.push('child');
      });

      await parent.destroy();

      expect(log).toEqual(['child', 'parent']);
      expect(child.destroyed).toBe(true);
    });

    it('unregisters onDestroy callbacks', async () => {
      const callback = vi.fn();
      const injector = Injector.create();
      const unregister = injector.get(DestroyRef).onDestroy(callback);

      unregister();
      await injector.destroy();

      expect(callback).not.toHaveBeenCalled();
    });

    it('runs every cleanup and reports all failures together', async () => {
      const ran = vi.fn();
      const injector = Injector.create();
      const ref = injector.get(DestroyRef);
      ref.onDestroy(() => {
        throw new Error('first');
      });
      ref.onDestroy(ran);
      ref.onDestroy(() => Promise.reject(new Error('second')));

      const error: unknown = await injector
        .destroy()
        .catch((caughtError: unknown) => caughtError);

      expect(ran).toHaveBeenCalled();
      expect(error).toBeInstanceOf(AggregateError);
      expect(
        (error as AggregateError).errors.map((e: Error) => e.message),
      ).toEqual(['second', 'first']);
    });

    it('is idempotent and rejects use afterwards', async () => {
      const callback = vi.fn();
      const injector = Injector.create({
        name: 'app',
        providers: [{ provide: URL_TOKEN, useValue: 'x' }],
      });
      injector.get(DestroyRef).onDestroy(callback);

      const first = injector.destroy();
      expect(injector.destroy()).toBe(first);
      await first;

      expect(callback).toHaveBeenCalledTimes(1);
      expect(injector.destroyed).toBe(true);
      expect(() => injector.get(URL_TOKEN)).toThrow(InjectorDestroyedError);
      expect(() => injector.get(URL_TOKEN)).toThrow(
        'Injector "app" has already been destroyed.',
      );
      expect(() => Injector.create({ parent: injector })).toThrow(
        InjectorDestroyedError,
      );
    });

    it('works with await using', async () => {
      const dispose = vi.fn();
      class Resource {
        [Symbol.dispose] = dispose;
      }

      {
        await using injector = Injector.create({ providers: [Resource] });
        injector.get(Resource);
      }

      expect(dispose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ownership of disposable values', () => {
  it('only disposes values in the injector that created them', async () => {
    const disposed: string[] = [];
    class Pool {
      static readonly providedIn = 'root';
      [Symbol.dispose](): void {
        disposed.push('pool');
      }
    }
    const SHARED = { [Symbol.dispose]: () => disposed.push('shared') };
    const SHARED_TOKEN = new InjectionToken<object>('SHARED');
    const POOL_ALIAS = new InjectionToken<Pool>('POOL_ALIAS');
    const SHARED_ALIAS = new InjectionToken<object>('SHARED_ALIAS');

    const root = Injector.create({
      providers: [{ provide: SHARED_TOKEN, useValue: SHARED }],
    });
    const child = Injector.create({
      parent: root,
      providers: [
        { provide: POOL_ALIAS, useFactory: () => inject(Pool) },
        { provide: SHARED_ALIAS, useFactory: () => inject(SHARED_TOKEN) },
      ],
    });

    expect(child.get(POOL_ALIAS)).toBe(root.get(Pool));
    expect(child.get(SHARED_ALIAS)).toBe(SHARED);
    await child.destroy();
    expect(disposed).toEqual([]);

    await root.destroy();
    expect(disposed).toEqual(['pool']);
  });
});

describe('providedIn', () => {
  it('is not inherited by subclasses', () => {
    class Clock {
      static readonly providedIn = 'root';

      now(): number {
        return 0;
      }
    }
    class FakeClock extends Clock {
      override now(): number {
        return 1;
      }
    }
    const injector = Injector.create();

    expect(injector.get(Clock).now()).toBe(0);
    expect(() => injector.get(FakeClock)).toThrow(
      'List FakeClock in providers',
    );
  });
});
