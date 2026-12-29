import {
  AsyncContext,
  inject,
  InjectionToken,
  provide,
} from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  type EventSink,
  type EventWatchOptions,
  provideHttp,
  provideRoutes,
  routes,
  type RouteTree,
  sse,
} from '../index.js';
import { testClient } from '../testing.js';

const apps: TestApplication[] = [];

const Place = new InjectionToken<string>('Place');

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function open(tree: RouteTree): Promise<Response> {
  const app = await createTestApplication({
    providers: [
      provide(Place, { useValue: 'here' }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  return testClient(app).get('/watch');
}

const watching = (
  setup: (events: EventSink) => () => void,
): Promise<Response> =>
  open(routes('/', (r) => [r.get('/watch', { handler: () => sse(setup) })]));

async function failureOf(response: Response): Promise<unknown> {
  await expect(response.text()).rejects.toThrow('ended before it was complete');
  return apps[0].logs.at(-1)?.fields['err'];
}

const dataOf = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => /^(data|event):/.test(line))
    .map((line) => line.replace('data: ', ''));

function script<T>(...values: (T | Error)[]): () => T {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;
    if (value instanceof Error) {
      throw value;
    }
    return value;
  };
}

describe('events.watch()', () => {
  it('sends the first value, then those that differ, until the last', async () => {
    const look = script({ n: 1 }, { n: 1 }, { n: 2 }, { n: 1 }, { n: 3 });
    const response = await watching((events) =>
      events.watch(look, { every: 1, until: ({ n }) => n === 3 }),
    );

    expect(dataOf(await response.text())).toEqual([
      '{"n":1}',
      '{"n":2}',
      '{"n":1}',
      '{"n":3}',
    ]);
  });

  it('looks in the injection context of the request, one look at a time', async () => {
    const User = new AsyncContext<string>('user');
    let looking = 0;
    let most = 0;
    let looks = 0;
    const response = await open(
      routes('/', (r) => [
        r.get('/watch', {
          middleware: [(_, next) => User.run('ada', next)],
          handler: () =>
            sse((events) =>
              events.watch(
                async () => {
                  looking += 1;
                  most = Math.max(most, looking);
                  await new Promise((resolve) => setTimeout(resolve, 10));
                  looking -= 1;
                  looks += 1;
                  return `${User.require()} ${inject(Place)} ${looks}`;
                },
                { every: 1, until: () => looks === 3 },
              ),
            ),
        }),
      ]),
    );

    expect(dataOf(await response.text())).toEqual([
      'ada here 1',
      'ada here 2',
      'ada here 3',
    ]);
    expect(most).toBe(1);
  });

  it('ends the stream when a look fails, and logs why', async () => {
    const response = await watching((events) =>
      events.watch(script(1, new Error('no table')), { every: 1 }),
    );
    expect(await failureOf(response)).toMatchObject({
      message: expect.stringContaining('no table'),
    });
  });

  it('ends the stream when a value has no JSON', async () => {
    const response = await watching((events) =>
      events.watch(() => undefined, { every: 1 }),
    );
    expect(await failureOf(response)).toMatchObject({
      message: expect.stringContaining('cannot be sent as JSON'),
    });
  });

  it('goes on after a failure with onError, and sends the same value again', async () => {
    const response = await watching((events) =>
      events.watch(script(1, 1, new Error('down'), 1, 2), {
        every: 1,
        event: 'value',
        until: (value) => value === 2,
        onError: () => events.send({ event: 'failed', data: 'try later' }),
      }),
    );

    expect(dataOf(await response.text())).toEqual([
      'event: value',
      '1',
      'event: failed',
      'try later',
      'event: value',
      '1',
      'event: value',
      '2',
    ]);
  });

  it('stops looking when the client leaves', async () => {
    const onError = vi.fn();
    const signals: AbortSignal[] = [];
    const response = await watching((events) =>
      events.watch(
        ({ signal }) => {
          signals.push(signal);
          return signals.length === 1
            ? 'first'
            : new Promise((_, reject) => {
                signal.addEventListener('abort', () => {
                  reject(new Error('aborted'));
                });
              });
        },
        { every: 1, onError },
      ),
    );
    await vi.waitFor(() => expect(signals).toHaveLength(2));

    await response.body?.cancel();

    await vi.waitFor(() => expect(signals[1].aborted).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signals).toHaveLength(2);
    expect(onError).not.toHaveBeenCalled();
  });

  it('stops looking when told to, and leaves the stream open', async () => {
    let looks = 0;
    const response = await watching((events) => {
      const stop = events.watch(() => (looks += 1), { every: 1 });
      setTimeout(() => {
        stop();
        const before = looks;
        setTimeout(() => {
          events.send({ data: `${looks - before} more` });
          events.close();
        }, 20);
      }, 20);
      return stop;
    });

    expect(dataOf(await response.text()).at(-1)).toBe('0 more');
  });

  it('is typed by r.events(), and sends only declared properties', async () => {
    const look = script(
      { n: 1, secret: 'a' },
      { n: 1, secret: 'b' },
      { n: 2, secret: 'c' },
    );
    const response = await open(
      routes('/', (r) => [
        r.events('/watch', {
          events: { count: z.object({ n: z.number() }) },
          open: (events) =>
            events.watch(look, {
              event: 'count',
              every: 1,
              until: ({ n }) => n === 2,
            }),
        }),
        r.events('/wrong', {
          events: { count: z.object({ n: z.number() }) },
          open: (events) =>
            // @ts-expect-error a count has a number
            events.watch(() => ({ n: 'one' }), { event: 'count', every: 1 }),
        }),
      ]),
    );

    expect(dataOf(await response.text())).toEqual([
      'event: count',
      '{"n":1}',
      'event: count',
      '{"n":2}',
    ]);
  });

  it.each([0, Number.POSITIVE_INFINITY])(
    'refuses to look every %s',
    async (every: EventWatchOptions<number>['every']) => {
      const response = await watching((events) =>
        events.watch(() => 1, { every }),
      );
      expect(await failureOf(response)).toMatchObject({
        message: expect.stringContaining('needs an every above 0'),
      });
    },
  );
});
