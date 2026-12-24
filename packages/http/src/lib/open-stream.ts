import { AsyncLocalStorage } from 'node:async_hooks';

import { type Injector, runInInjectionContext } from '@tessellation/core';

import { contextOf, type StreamBody, type StreamChunk } from './streaming.js';

export function openStream(
  body: StreamBody,
  injector: Injector,
  signal: AbortSignal,
): AsyncIterator<StreamChunk> {
  return contextOf(body)(() =>
    runInInjectionContext(injector, () => {
      const run = AsyncLocalStorage.snapshot();
      const iterator = body.open(signal)[Symbol.asyncIterator]();
      return {
        next: () => run(() => iterator.next()),
        return: () =>
          run(
            () =>
              iterator.return?.() ??
              Promise.resolve({ done: true, value: undefined }),
          ),
      };
    }),
  );
}
