import {
  CircularDependencyError,
  InjectorDestroyedError,
  InvalidProviderError,
  NoProviderError,
} from './errors.js';
import { type InjectOptions, runInInjectionContext } from './inject.js';
import type { Provider } from './provider.js';
import {
  InjectionToken,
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

/** Cleanup for the injector that created the caller: `inject(DestroyRef)`. */
export abstract class DestroyRef {
  /**
   * Runs `callback` when the injector is destroyed, in reverse order of
   * registration. Returns a function that unregisters it.
   */
  abstract onDestroy(callback: () => void | Promise<void>): () => void;

  /** True once destruction has started. */
  abstract readonly destroyed: boolean;
}

/**
 * Resolves tokens to values, created lazily and cached for the lifetime of
 * the injector that provides them. `InjectionToken`s with a `factory` and
 * classes need no provider: the root injector creates them on first use. A
 * class with no members at runtime, such as an abstract one, is never
 * created: it needs a provider.
 */
export abstract class Injector implements AsyncDisposable {
  abstract readonly name: string;
  abstract readonly parent: Injector | null;

  /** True once destruction has started. */
  abstract readonly destroyed: boolean;

  abstract get<T>(
    token: ProviderToken<T>,
    options: InjectOptions & { optional: true },
  ): T | undefined;
  abstract get<T>(token: ProviderToken<T>, options?: InjectOptions): T;

  /**
   * Destroys child injectors, then disposes created instances and runs
   * `onDestroy` callbacks in reverse order. Idempotent.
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
  readonly factories: (() => unknown)[];
  readonly multi: boolean;
  value: unknown;
}

type SingleProvider = Exclude<Provider, readonly Provider[]>;
type ObjectProvider = Exclude<SingleProvider, Type<unknown>>;

const resolutionPath: unknown[] = [];

const claimed = new WeakSet<object>();

interface NewRecord {
  readonly token: unknown;
  readonly multi: boolean;
  readonly factory: () => unknown;
}

class StandardInjector extends Injector implements DestroyRef {
  readonly name: string;
  readonly parent: Injector | null;

  private readonly records = new Map<unknown, ProviderRecord>();
  private readonly cleanups: (() => unknown)[] = [];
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
  ): T | undefined;
  override get<T>(token: ProviderToken<T>, options?: InjectOptions): T;
  override get<T>(
    token: ProviderToken<T>,
    options: InjectOptions = {},
  ): T | undefined {
    this.assertActive();

    if (options.self === true && options.skipSelf === true) {
      throw new Error(
        'inject() options "self" and "skipSelf" cannot be combined.',
      );
    }

    if (options.skipSelf !== true) {
      const record = this.records.get(token);
      if (record !== undefined) {
        return this.resolveToken(token, record);
      }
    }

    if (this.parent !== null) {
      if (options.self !== true) {
        return this.parent.get(token, { optional: options.optional });
      }
    } else if (options.skipSelf !== true) {
      const factory = this.rootFactory(token);
      if (factory !== undefined) {
        const record: ProviderRecord = {
          factories: [factory],
          multi: false,
          value: NOT_CREATED,
        };
        this.records.set(token, record);
        return this.resolveToken(token, record);
      }
    }

    if (options.optional === true) {
      return undefined;
    }

    throw new NoProviderError(
      token,
      [...resolutionPath, token],
      hintFor(token),
    );
  }

  onDestroy(callback: () => void | Promise<void>): () => void {
    this.assertActive();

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

  private resolveToken<T>(token: ProviderToken<T>, record: ProviderRecord): T {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a token's record holds a value of the token's type.
    return this.resolve(token, record) as T;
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

    try {
      const value = runInInjectionContext(this, () =>
        record.multi
          ? record.factories.map((factory) => factory())
          : record.factories[0]?.(),
      );
      record.value = value;
      return value;
    } catch (error) {
      record.value = NOT_CREATED;
      throw error;
    } finally {
      resolutionPath.pop();
    }
  }

  private register(provider: SingleProvider): void {
    if (typeof provider === 'function') {
      this.addRecord(provider, {
        token: provider,
        multi: false,
        factory: this.classFactory(provider),
      });
      return;
    }

    const candidate: unknown = provider;
    if (
      candidate === null ||
      typeof candidate !== 'object' ||
      !('provide' in candidate)
    ) {
      throw new InvalidProviderError(
        provider,
        `expected a class or an object with a "provide" property, got ${describe(provider)}.`,
      );
    }

    this.addRecord(provider, {
      token: provider.provide,
      multi: provider.multi === true,
      factory: this.providerFactory(provider),
    });
  }

  private providerFactory(provider: ObjectProvider): () => unknown {
    const { provide } = provider;

    if ('useValue' in provider) {
      const { useValue } = provider;
      if (
        (typeof useValue === 'object' && useValue !== null) ||
        typeof useValue === 'function'
      ) {
        claimed.add(useValue);
      }
      return () => useValue;
    }
    if ('useClass' in provider) {
      return this.classFactory(provider.useClass);
    }
    if ('useFactory' in provider) {
      const { useFactory } = provider;
      if (typeof useFactory !== 'function') {
        throw new InvalidProviderError(
          provider,
          `useFactory for ${tokenName(provide)} must be a function.`,
        );
      }
      return () => this.own(useFactory());
    }
    if ('useExisting' in provider) {
      const { useExisting } = provider;
      return () => this.get(useExisting);
    }
    throw new InvalidProviderError(
      provider,
      `provider for ${tokenName(provide)} must define useValue, useClass, useFactory or useExisting.`,
    );
  }

  private addRecord(
    provider: SingleProvider,
    { token, multi, factory }: NewRecord,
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
      this.records.set(token, {
        factories: [factory],
        multi,
        value: NOT_CREATED,
      });
    }
  }

  private rootFactory(token: unknown): (() => unknown) | undefined {
    if (token instanceof InjectionToken) {
      const factory: (() => unknown) | undefined = token.factory;
      return factory === undefined ? undefined : () => this.own(factory());
    }

    if (isClass(token) && token.length === 0 && !looksAbstract(token)) {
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
    if (isProviderList(provider)) {
      yield* flatten(provider);
    } else {
      yield provider;
    }
  }
}

function isProviderList(provider: Provider): provider is readonly Provider[] {
  return Array.isArray(provider);
}

const EMPTY_CLASS = /^class(?:\s+[\w$]+)?(?:\s+extends\s[^{]*)?\s*\{\s*\}$/;

function looksAbstract(cls: Type<unknown>): boolean {
  const source = Function.prototype.toString
    .call(cls)
    .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  if (!EMPTY_CLASS.test(source)) {
    return false;
  }
  const parent: unknown = Reflect.getPrototypeOf(cls);
  return !isClass(parent) || looksAbstract(parent);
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
  if (token instanceof InjectionToken) {
    return token.hint;
  }
  if (!isClass(token)) {
    return undefined;
  }

  if (looksAbstract(token)) {
    return `${token.name} has no members at runtime, so it looks abstract: list an implementation in providers, such as provide(${token.name}, { useClass: ... }).`;
  }

  if (token.length > 0) {
    return `${token.name} takes constructor arguments, so it cannot be created automatically. Use inject() for its dependencies instead.`;
  }

  return undefined;
}
