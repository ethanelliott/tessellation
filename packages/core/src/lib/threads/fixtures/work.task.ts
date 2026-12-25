import { setTimeout as sleep } from 'node:timers/promises';
import { threadId } from 'node:worker_threads';

type Input =
  | { readonly do: 'sum'; readonly bytes: Uint8Array }
  | { readonly do: 'wait'; readonly ms: number }
  | { readonly do: 'spin' | 'fail' | 'fail-oddly' | 'exit' | 'function' };

export async function work(input: Input): Promise<unknown> {
  if (input.do === 'exit') {
    process.exit(3);
  }
  switch (input.do) {
    case 'sum':
      return input.bytes.reduce((sum, byte) => sum + byte, 0);
    case 'wait':
      await sleep(input.ms);
      return threadId;
    case 'spin':
      return spin();
    case 'fail':
      throw new RangeError('out of range');
    case 'fail-oddly':
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a task may throw what can't be copied to another thread.
      throw () => 'odd';
    case 'function':
      return () => 1;
  }
}

function spin(): never {
  for (;;) {
    Math.random();
  }
}
