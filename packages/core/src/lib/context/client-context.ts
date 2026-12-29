import { AsyncLocalStorage } from 'node:async_hooks';

type Scope = 'client' | 'application';

const scope = new AsyncLocalStorage<Scope>();

export function runForClient<R>(fn: () => R): R {
  return scope.run('client', fn);
}

export function runForApplication<R>(fn: () => R): R {
  return scope.getStore() === 'client' ? scope.run('application', fn) : fn();
}

export function keepClient<A extends unknown[], R>(
  listener: (...args: A) => R,
): (...args: A) => R {
  if (scope.getStore() !== 'client') {
    return (...args) => listener(...args);
  }
  const asClient = AsyncLocalStorage.snapshot();
  return (...args) => asClient(listener, ...args);
}
