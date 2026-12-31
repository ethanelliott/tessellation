import { currentSignal } from '@tessellation/core';
import { untilAborted } from '@tessellation/core/integration';

export async function* arriving(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array, void, undefined> {
  const signal = currentSignal();
  if (signal === undefined) {
    yield* chunks;
    return;
  }
  const source = chunks[Symbol.asyncIterator]();
  let ended = false;
  try {
    while (!ended) {
      const next = await untilAborted(() => source.next(), signal);
      if (next.done === true) {
        ended = true;
      } else {
        yield next.value;
      }
    }
  } finally {
    if (!ended) {
      void Promise.allSettled([source.return?.()]);
    }
  }
}
