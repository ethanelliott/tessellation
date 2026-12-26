import { describe, expect, it, onTestFinished } from 'vitest';

import { createApplication } from '../application/application.js';
import { provideConfigValues } from '../config/config-options.js';
import type { work as workTask } from './fixtures/work.task.js';
import {
  defineThreadTask,
  provideThreads,
  Threads,
  ThreadsBusyError,
} from './threads.js';

const url = new URL('./fixtures/work.task.js', import.meta.url);
const work = defineThreadTask<typeof workTask>('work', url);

async function started(threads: object = {}): Promise<Threads> {
  const app = createApplication({
    providers: [
      provideConfigValues({ threads, logging: { level: 'silent' } }),
      provideThreads(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return app.injector.get(Threads);
}

describe('Threads', () => {
  it('runs tasks on other threads, no more than max at once', async () => {
    const threads = await started({ max: 2 });
    const ids = await Promise.all(
      Array.from({ length: 6 }, () =>
        threads.run(work, { do: 'wait', ms: 20 }),
      ),
    );
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain(0);
  });

  it('hands buffers over when asked to', async () => {
    const threads = await started({ max: 1 });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await threads.run(work, { do: 'sum', bytes })).toBe(6);
    expect(bytes).toHaveLength(3);
    expect(
      await threads.run(
        work,
        { do: 'sum', bytes },
        { transfer: [bytes.buffer] },
      ),
    ).toBe(6);
    expect(bytes).toHaveLength(0);
  });

  it('ends a task that never stops, and goes on with the next', async () => {
    const threads = await started({ max: 1 });
    const endless = threads.run(work, { do: 'spin' }, { timeout: '100ms' });
    const next = threads.run(work, { do: 'wait', ms: 1 });
    await expect(endless).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(await next).toBeGreaterThan(0);
  });

  it('stops waiting when the signal aborts', async () => {
    const threads = await started({ max: 1 });
    const first = threads.run(work, { do: 'wait', ms: 50 });
    await expect(
      threads.run(work, { do: 'spin' }, { signal: AbortSignal.timeout(10) }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(await first).toBeGreaterThan(0);
  });

  it('passes errors on, and survives a thread that ends', async () => {
    const threads = await started({ max: 1 });
    await expect(threads.run(work, { do: 'fail' })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(threads.run(work, { do: 'fail-oddly' })).rejects.toThrow(
      'odd',
    );
    await expect(threads.run(work, { do: 'function' })).rejects.toThrow(
      /can ?not be cloned|could not be cloned/,
    );
    await expect(threads.run(work, { do: 'exit' })).rejects.toThrow(
      'The thread ended before its task did.',
    );
    expect(await threads.run(work, { do: 'wait', ms: 1 })).toBeGreaterThan(0);

    const missing = defineThreadTask<() => void>('missing', url);
    await expect(threads.run(missing, undefined)).rejects.toThrow(
      'work.task.ts does not export a function "missing"',
    );
  });

  it('refuses tasks past the queue', async () => {
    const threads = await started({ max: 1, queue: 0 });
    const first = threads.run(work, { do: 'wait', ms: 20 });
    await expect(
      threads.run(work, { do: 'wait', ms: 1 }),
    ).rejects.toBeInstanceOf(ThreadsBusyError);
    await first;
  });

  it('ends idle threads', async () => {
    const threads = await started({ max: 1, idleTimeout: '10ms' });
    const first = await threads.run(work, { do: 'wait', ms: 1 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await threads.run(work, { do: 'wait', ms: 1 })).not.toBe(first);
  });
});
