import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A value available to everything inside `run()`, across awaits.
 *
 * ```ts
 * const Tenant = new AsyncContext<{ id: string }>('tenant');
 * Tenant.run({ id: 'acme' }, () => Tenant.require().id);
 * ```
 */
export class AsyncContext<T> {
  private readonly storage = new AsyncLocalStorage<T>();

  /** @param name Used in error messages. */
  constructor(readonly name: string) {}

  /** Runs `fn` with `value` as the current value; nested runs shadow outer ones. */
  run<R>(value: T, fn: () => R): R {
    return this.storage.run(value, fn);
  }

  /** The current value, or undefined outside `run()`. */
  get(): T | undefined {
    return this.storage.getStore();
  }

  /** The current value; throws outside `run()`. */
  require(): T {
    const value = this.storage.getStore();
    if (value === undefined) {
      throw new Error(
        `No ${this.name} is available here: this code is not running inside ${this.name}.run().`,
      );
    }
    return value;
  }
}
