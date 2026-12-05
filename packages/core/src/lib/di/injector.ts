import {
  CircularDependencyError,
  InjectorDestroyedError,
  InvalidProviderError,
  NoProviderError,
} from './errors.js';
import { type InjectOptions, setCurrentInjector } from './inject.js';
import type { Provider } from './provider.js';
import {
  InjectionToken,
  type ProvidedIn,
  type ProviderToken,
  tokenName,
  type Type,
} from './token.js';

export interface InjectorOptions {
  /** Providers registered in this injector. Nested arrays are flattened. */
  providers?: readonly Provider[];
  /** Tokens not provided here are looked up in the parent. */
  parent?: Injector;
  /** Used in error messages. */
  name?: string;
}

/**
 * Registers cleanup work that runs when the owning injector is destroyed.
 * `inject(DestroyRef)` returns the injector that created the caller.
 */
export abstract class DestroyRef {
  static readonly providedIn: ProvidedIn = null;

  /**
   * Registers a callback to run when the injector is destroyed. Callbacks and
   * disposable instances are cleaned up together, in reverse order of
   * registration. Returns a function that unregisters the callback.
   */
  abstract onDestroy(callback: () => void | Promise<void>): () => void;

  /** True once destruction has started. */
  abstract readonly destroyed: boolean;
}

/**
 * Resolves tokens to values. Values are created lazily on first request and
 * cached for the lifetime of the injector that declares their provider.
 *
 * Tokens that no injector in the chain provides fall back to the root (the
 * injector without a parent): it creates classes and InjectionTokens with a
 * `factory` on demand. See {@link ProvidedIn}.
 */
export abstract class Injector implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  abstract readonly name: string;
  abstract readonly parent: Injector | null;

  /** True once destruction has started. */
  abstract readonly destroyed: boolean;

  abstract get<T>(
    token: ProviderToken<T>,
    options: InjectOptions & { optional: true },
  ): T | null;
  abstract get<T>(token: ProviderToken<T>, options?: InjectOptions): T;

  /**
   * Destroys child injectors, then disposes every instance this injector
   * created and runs `onDestroy` callbacks, in reverse order of creation.
   * Calling it again returns the same promise.
   */
  abstract destroy(): Promise<void>;

  abstract [Symbol.asyncDispose](): Promise<void>;

  static create(options: InjectorOptions = {}): Injector {
    return new StandardInjector(options);
  }
}

const NOT_CREATED = Symbol('NOT_CREATED');
const CREATING = Symbol('CREATING');

interface ProviderRecord {
  readonly factories: Array<() => unknown>;
  readonly multi: boolean;
  value: unknown;
}

type SingleProvider = Exclude<Provider, readonly Provider[]>;

/**
 * Tokens currently being created, outermost first, across all injectors.
 * Used for circular dependency detection messages and error paths.
 */
const resolutionPath: unknown[] = [];

/**
 * Values some injector is responsible for, across all injectors. A factory may
 * return a value another injector created (`useFactory: () => inject(Pool)`)
 * or one given with `useValue`; only the injector that created a value
 * disposes it, so a short-lived child never disposes its parent's singletons.
 */
const claimed = new WeakSet<object>();

class StandardInjector extends Injector implements DestroyRef {
  readonly name: string;
  readonly parent: Injector | null;

  private readonly records = new Map<unknown, ProviderRecord>();
  private readonly cleanups: Array<() => unknown> = [];
  private readonly children = new Set<StandardInjector>();
  private state: 'active' | 'destroying' | 'destroyed' = 'active';
  private destroyPromise?: Promise<void>;

  constructor({ providers = [], parent, name = 'injector' }: InjectorOptions) {
    super();
    this.name = name;
    this.parent = parent ?? null;

    const self: ProviderRecord = {
      factories: [() => this],
      multi: false,
      value: this,
    };
    this.records.set(Injector, self);
    this.records.set(DestroyRef, self);

    for (const provider of flatten(providers)) {
      this.register(provider);
    }

    // Only attach to the parent once registration can no longer throw.
    if (parent instanceof StandardInjector) {
      parent.assertActive();
      parent.children.add(this);
    }
  }

  get destroyed(): boolean {
    return this.state !== 'active';
  }

  override get<T>(
    token: ProviderToken<T>,
    options: InjectOptions & { optional: true },
  ): T | null;
  override get<T>(token: ProviderToken<T>, options?: InjectOptions): T;
  override get<T>(
    token: ProviderToken<T>,
    options: InjectOptions = {},
  ): T | null {
    this.assertActive();

    if (options.self && options.skipSelf) {
      throw new Error(
        'inject() options "self" and "skipSelf" cannot be combined.',
      );
    }

    if (!options.skipSelf) {
      const record = this.records.get(token);
      if (record !== undefined) {
        return this.resolve(token, record) as T;
      }
    }

    if (this.parent !== null) {
      if (!options.self) {
        return this.parent.get(token, { optional: options.optional });
      }
    } else if (!options.skipSelf) {
      // This is the root injector: create root-provided tokens on demand.
      const factory = this.rootFactory(token);
      if (factory !== undefined) {
        const record: ProviderRecord = {
          factories: [factory],
          multi: false,
          value: NOT_CREATED,
        };
        this.records.set(token, record);
        return this.resolve(token, record) as T;
      }
    }

    if (options.optional) {
      return null;
    }

    throw new NoProviderError(
      token,
      [...resolutionPath, token],
      hintFor(token),
    );
  }

  onDestroy(callback: () => void | Promise<void>): () => void {
    this.assertActive();

    // Wrap so the same callback registered twice gets two distinct entries.
    const entry = (): unknown => callback();
    this.cleanups.push(entry);

    return () => {
      const index = this.cleanups.indexOf(entry);
      if (index !== -1) {
        this.cleanups.splice(index, 1);
      }
    };
  }

  override destroy(): Promise<void> {
    this.destroyPromise ??= this.runDestroy();
    return this.destroyPromise;
  }

  override [Symbol.asyncDispose](): Promise<void> {
    return this.destroy();
  }

  private async runDestroy(): Promise<void> {
    this.state = 'destroying';
    const errors: unknown[] = [];

    for (const child of [...this.children].reverse()) {
      try {
        await child.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    for (
      let cleanup = this.cleanups.pop();
      cleanup !== undefined;
      cleanup = this.cleanups.pop()
    ) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }

    this.records.clear();
    if (this.parent instanceof StandardInjector) {
      this.parent.children.delete(this);
    }
    this.state = 'destroyed';

    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `${errors.length} error(s) while destroying injector "${this.name}"`,
      );
    }
  }

  private assertActive(): void {
    if (this.state !== 'active') {
      throw new InjectorDestroyedError(this.name);
    }
  }

  private resolve(token: unknown, record: ProviderRecord): unknown {
    if (record.value === CREATING) {
      throw new CircularDependencyError([...resolutionPath, token]);
    }

    if (record.value !== NOT_CREATED) {
      return record.value;
    }

    record.value = CREATING;
    resolutionPath.push(token);
    const previous = setCurrentInjector(this);

    try {
      const value = record.multi
        ? record.factories.map((factory) => factory())
        : record.factories[0]?.();
      record.value = value;
      return value;
    } catch (error) {
      record.value = NOT_CREATED;
      throw error;
    } finally {
      setCurrentInjector(previous);
      resolutionPath.pop();
    }
  }

  private register(provider: SingleProvider): void {
    if (typeof provider === 'function') {
      this.addRecord(provider, false, this.classFactory(provider), provider);
      return;
    }

    if (
      provider === null ||
      typeof provider !== 'object' ||
      !('provide' in provider)
    ) {
      throw new InvalidProviderError(
        provider,
        `expected a class or an object with a "provide" property, got ${describe(provider)}.`,
      );
    }

    const { provide } = provider;
    let factory: () => unknown;

    if ('useValue' in provider) {
      const { useValue } = provider;
      // Never owned by any injector, including one whose factory returns it.
      if (
        (typeof useValue === 'object' && useValue !== null) ||
        typeof useValue === 'function'
      ) {
        claimed.add(useValue);
      }
      factory = () => useValue;
    } else if ('useClass' in provider) {
      factory = this.classFactory(provider.useClass);
    } else if ('useFactory' in provider) {
      const { useFactory } = provider;
      if (typeof useFactory !== 'function') {
        throw new InvalidProviderError(
          provider,
          `useFactory for ${tokenName(provide)} must be a function.`,
        );
      }
      factory = () => this.own(useFactory());
    } else if ('useExisting' in provider) {
      const { useExisting } = provider;
      factory = () => this.get(useExisting);
    } else {
      throw new InvalidProviderError(
        provider,
        `provider for ${tokenName(provide)} must define useValue, useClass, useFactory or useExisting.`,
      );
    }

    this.addRecord(provide, provider.multi === true, factory, provider);
  }

  private addRecord(
    token: unknown,
    multi: boolean,
    factory: () => unknown,
    provider: SingleProvider,
  ): void {
    const existing = this.records.get(token);

    if (existing !== undefined && existing.multi !== multi) {
      throw new InvalidProviderError(
        provider,
        `${tokenName(token)} mixes multi and non-multi providers.`,
      );
    }

    if (multi && existing !== undefined) {
      existing.factories.push(factory);
    } else {
      // A later non-multi provider replaces an earlier one, which makes
      // overriding a provider (e.g. in tests) a matter of listing it last.
      this.records.set(token, {
        factories: [factory],
        multi,
        value: NOT_CREATED,
      });
    }
  }

  /**
   * The factory for a token that is available in the root injector without a
   * provider: an InjectionToken with a `factory`, or a class that takes no
   * constructor arguments and has not opted out with `providedIn = null`.
   */
  private rootFactory(token: unknown): (() => unknown) | undefined {
    if (token instanceof InjectionToken) {
      const { factory } = token;
      return factory === undefined ? undefined : () => this.own(factory());
    }

    if (isClass(token) && token.length === 0 && providedIn(token) !== null) {
      return this.classFactory(token);
    }

    return undefined;
  }

  private classFactory(cls: unknown): () => unknown {
    if (!isClass(cls)) {
      const name = typeof cls === 'function' ? cls.name : '';
      throw new InvalidProviderError(
        cls,
        typeof cls === 'function'
          ? `"${name}" is a function, not a class. If it returns providers, call it: ${name}().`
          : `expected a class, got ${describe(cls)}.`,
      );
    }

    return () => this.own(new cls());
  }

  /** Tracks a value the injector created so it is disposed on destroy. */
  private own<T>(value: T): T {
    if (
      (typeof value === 'object' && value !== null) ||
      typeof value === 'function'
    ) {
      const target = value as object & Partial<AsyncDisposable & Disposable>;
      if (!claimed.has(target)) {
        const asyncDispose = target[Symbol.asyncDispose];
        const dispose = target[Symbol.dispose];
        if (typeof asyncDispose === 'function') {
          claimed.add(target);
          this.cleanups.push(() => asyncDispose.call(target));
        } else if (typeof dispose === 'function') {
          claimed.add(target);
          this.cleanups.push(() => dispose.call(target));
        }
      }
    }

    return value;
  }
}

function* flatten(providers: readonly Provider[]): Generator<SingleProvider> {
  for (const provider of providers) {
    if (Array.isArray(provider)) {
      yield* flatten(provider as readonly Provider[]);
    } else {
      yield provider as SingleProvider;
    }
  }
}

/**
 * A class's own `providedIn`. Not inherited: a concrete class extending an
 * abstract one marked `providedIn = null` is still root-provided.
 */
function providedIn(cls: Type<unknown>): ProvidedIn | undefined {
  return Object.hasOwn(cls, 'providedIn')
    ? (cls as { providedIn?: ProvidedIn }).providedIn
    : undefined;
}

function isClass(value: unknown): value is Type<unknown> {
  return (
    typeof value === 'function' &&
    /^class[\s{]/.test(Function.prototype.toString.call(value))
  );
}

function describe(value: unknown): string {
  if (value === null) {
    return 'null';
  }

  if (typeof value === 'object') {
    return `an object with keys {${Object.keys(value).join(', ')}}`;
  }

  return typeof value;
}

function hintFor(token: unknown): string | undefined {
  if (!isClass(token)) {
    return undefined;
  }

  if (providedIn(token) === null) {
    return `${token.name} sets providedIn = null, so it must be listed in providers.`;
  }

  if (token.length > 0) {
    return `${token.name} takes constructor arguments, so it cannot be created automatically. Use inject() for its dependencies instead.`;
  }

  return undefined;
}
