import { AsyncLocalStorage } from 'node:async_hooks';

import { type Injector, runInInjectionContext } from '@tessellation/core';
import { runForClient } from '@tessellation/core/integration';

import { contextOf, type StreamBody, type StreamChunk } from './streaming.js';

export function openStream(
  body: StreamBody,
  injector: Injector,
  signal: AbortSignal,
): AsyncIterator<StreamChunk> {
  return contextOf(body)(() =>
    runInInjectionContext(injector, () => {
      const run = runForClient(() => AsyncLocalStorage.snapshot());
      const iterator = run(() => body.open(signal)[Symbol.asyncIterator]());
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
