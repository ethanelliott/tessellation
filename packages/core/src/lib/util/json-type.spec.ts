import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  Cache,
  defineQueue,
  type Json,
  provideCache,
  provideWorker,
} from '../../index.js';
import { createTestApplication } from '../../testing.js';

interface Plain {
  readonly id: number;
  name?: string;
  tags: readonly string[];
  size: 'large' | 'small' | null;
}

interface Tree {
  value: string;
  children: Tree[];
}

interface Event {
  at: Date;
  after?: Date;
  days: Date[];
  pair: [Date, number];
  inside: { at: Date | null };
  run: () => void;
  seen: Map<string, number>;
}

describe('Json', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('leaves what JSON keeps, by the same type', () => {
    expectTypeOf<Json<Plain>>().toEqualTypeOf<Plain>();
    expectTypeOf<Json<Tree>>().toExtend<Tree>();
    expectTypeOf<Tree>().toExtend<Json<Tree>>();
    expectTypeOf<Json<Tree>['children'][number]['value']>().toBeString();
    expectTypeOf<Json<string | undefined>>().toEqualTypeOf<
      string | undefined
    >();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any stays any.
    expectTypeOf<Json<any>>().toBeAny();
    expectTypeOf<Json<unknown>>().toBeUnknown();
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('says what becomes of the rest', () => {
    expectTypeOf<Json<Event>>().toEqualTypeOf<{
      at: string;
      after?: string;
      days: string[];
      pair: [string, number];
      inside: { at: string | null };
    }>();
    expectTypeOf<Json<bigint>>().toBeNever();
  });

  it('is what a worker gets', () => {
    const worker = provideWorker({
      queue: defineQueue<{ at: Date }>('events'),
      run: async ({ data, step }) => {
        expectTypeOf(data.at).toEqualTypeOf<string>();
        const paid = await step('pay', () => ({ at: new Date() }));
        expectTypeOf(paid.at).toEqualTypeOf<string>();
      },
    });
    expect(worker).toBeDefined();
  });
});

describe('Cache.getOrSet()', () => {
  it('gives the same copy whether the value was cached or not', async () => {
    await using app = await createTestApplication({
      providers: [provideCache()],
    });
    const load = (): { at: Date } => ({ at: new Date(0) });

    const first = await app.get(Cache).getOrSet('event', load);
    const second = await app.get(Cache).getOrSet('event', load);

    expectTypeOf(first.at).toEqualTypeOf<string>();
    expect(first).toEqual({ at: '1970-01-01T00:00:00.000Z' });
    expect(second).toEqual(first);
  });
});
