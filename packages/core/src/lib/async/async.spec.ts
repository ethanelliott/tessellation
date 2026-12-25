import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';

import { concurrently } from './concurrently.js';
import { Loader } from './loader.js';
import { retry } from './retry.js';

describe('retry()', () => {
  it('runs the work until it succeeds', async () => {
    const attempts: number[] = [];
    const result = await retry(
      ({ attempt }) => {
        attempts.push(attempt);
        if (attempt < 3) {
          throw new Error('not yet');
        }
        return 'done';
      },
      { delay: 1 },
    );
    expect(result).toBe('done');
    expect(attempts).toEqual([1, 2, 3]);
  });

  it('throws the last error, or one it should not retry', async () => {
    const failing = vi.fn(({ attempt }: { attempt: number }) => {
      throw new Error(`failure ${attempt}`);
    });
    await expect(retry(failing, { attempts: 2, delay: 1 })).rejects.toThrow(
      'failure 2',
    );
    await expect(
      retry(failing, { delay: 1, when: () => false }),
    ).rejects.toThrow('failure 1');
    expect(failing).toHaveBeenCalledTimes(3);
    await expect(retry(failing, { attempts: 0 })).rejects.toThrow(RangeError);
  });

  it('stops while it waits when the signal aborts', async () => {
    const signal = AbortSignal.timeout(20);
    await expect(
      retry(() => Promise.reject(new Error('no')), { delay: '1h', signal }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});

describe('concurrently()', () => {
  it('keeps to the limit and the order', async () => {
    let running = 0;
    let most = 0;
    const results = await concurrently(
      [5, 1, 4, 2, 3],
      { limit: 2 },
      async (ms, { index }) => {
        running += 1;
        most = Math.max(most, running);
        await sleep(ms);
        running -= 1;
        return `${index}:${ms}`;
      },
    );
    expect(results).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3']);
    expect(most).toBe(2);
    expect(await concurrently([], { limit: 1 }, () => 1)).toEqual([]);
  });

  it('reads a stream no faster than the work goes', async () => {
    let read = 0;
    let done = 0;
    let furthest = 0;
    async function* numbers(): AsyncGenerator<number> {
      while (read < 10) {
        await sleep(0);
        read += 1;
        furthest = Math.max(furthest, read - done);
        yield read;
      }
    }
    await concurrently(numbers(), { limit: 3 }, async () => {
      await sleep(3);
      done += 1;
    });
    expect(done).toBe(10);
    expect(furthest).toBeLessThanOrEqual(3);
  });

  it('starts no more after a failure, and waits for those running', async () => {
    const started: number[] = [];
    const aborted: number[] = [];
    await expect(
      concurrently([0, 1, 2, 3], { limit: 2 }, async (item, { signal }) => {
        started.push(item);
        if (item === 1) {
          throw new Error('one failed');
        }
        await sleep(10);
        if (signal.aborted) {
          aborted.push(item);
        }
      }),
    ).rejects.toThrow('one failed');
    expect(started).toEqual([0, 1]);
    expect(aborted).toEqual([0]);
  });

  it('stops when the signal aborts or the items fail', async () => {
    const controller = new AbortController();
    await expect(
      concurrently([1, 2], { limit: 1, signal: controller.signal }, () => {
        controller.abort(new Error('stopped'));
      }),
    ).rejects.toThrow('stopped');

    async function* broken(): AsyncGenerator<number> {
      yield 1;
      throw new Error('no more rows');
    }
    await expect(concurrently(broken(), { limit: 1 }, () => 1)).rejects.toThrow(
      'no more rows',
    );
  });
});

describe('Loader', () => {
  const squares = (
    options?: ConstructorParameters<typeof Loader>[1],
  ): { loader: Loader<number, number>; calls: number[][] } => {
    const calls: number[][] = [];
    const loader = new Loader<number, number>((keys) => {
      calls.push(keys);
      return Promise.resolve(
        new Map(keys.filter((key) => key > 0).map((key) => [key, key * key])),
      );
    }, options);
    return { loader, calls };
  };

  it('loads the keys asked for in one turn together, each once', async () => {
    const { loader, calls } = squares();
    const nested = async (key: number): Promise<number | undefined> => {
      await Promise.resolve();
      return loader.load(key);
    };
    expect(
      await Promise.all([
        loader.load(1),
        loader.load(2),
        loader.load(1),
        nested(3),
        loader.load(-1),
      ]),
    ).toEqual([1, 4, 1, 9, undefined]);
    expect(await loader.load(2)).toBe(4);
    expect(calls).toEqual([[1, 2, -1, 3]]);

    loader.clear(2);
    await Promise.all([loader.load(1), loader.load(2)]);
    expect(calls.at(-1)).toEqual([2]);
    loader.clear();
    await loader.load(1);
    expect(calls).toHaveLength(3);
  });

  it('splits batches at maxBatch', async () => {
    const { loader, calls } = squares({ maxBatch: 2 });
    await Promise.all([1, 2, 3, 4, 5].map((key) => loader.load(key)));
    expect(calls).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('tries again after a failure', async () => {
    let fail = true;
    const loader = new Loader<string, string>((keys) =>
      fail
        ? Promise.reject(new Error('down'))
        : Promise.resolve(new Map(keys.map((key) => [key, key]))),
    );
    await expect(loader.load('a')).rejects.toThrow('down');
    fail = false;
    expect(await loader.load('a')).toBe('a');
  });
});
