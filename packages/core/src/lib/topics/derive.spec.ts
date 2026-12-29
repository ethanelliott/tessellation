import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest';

import {
  AsyncContext,
  defineTopic,
  deriveTopic,
  inject,
  InjectionToken,
  Injector,
  LOG_SINK,
  type LogRecord,
  provide,
} from '../../index.js';

interface Price {
  readonly amount: number;
  readonly change: number;
}

interface Reading {
  readonly device: string;
  readonly value: number;
}

const Prices = defineTopic<Price>('prices', { replay: true });
const Rates = defineTopic<number>('rates', { replay: true });
const Orders = defineTopic<number>('orders');
const Readings = defineTopic<Reading, string>('readings', {
  replay: true,
  key: ({ device }) => device,
});

const price = (amount: number, change = 1): Price => ({ amount, change });

let logs: LogRecord[] = [];

function create(): Injector {
  logs = [];
  return Injector.create({
    providers: [
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('deriveTopic()', () => {
  it('changes values, and leaves out those that are undefined', () => {
    const Totals = deriveTopic('totals', [Prices], {
      value: ({ amount, change }) => (change === 0 ? undefined : amount * 2),
    });
    const injector = create();
    const seen: number[] = [];
    injector.get(Totals).subscribe((total) => seen.push(total));

    for (const next of [price(1), price(2, 0), price(3)]) {
      injector.get(Prices).publish(next);
    }

    expect(seen).toEqual([2, 6]);
  });

  it('combines the latest of each source, once all have one', () => {
    const Quotes = deriveTopic('quotes', [Prices, Rates], {
      value: ({ amount }, rate) => amount * rate,
    });
    const injector = create();
    const seen: number[] = [];
    injector.get(Quotes).subscribe((quote) => seen.push(quote));

    injector.get(Prices).publish(price(10));
    expect(seen).toEqual([]);
    injector.get(Rates).publish(2);
    injector.get(Prices).publish(price(20));

    expect(seen).toEqual([20, 40]);
  });

  it('publishes the first value at once, and then the latest every so often', () => {
    const Slow = deriveTopic('slow', [Rates], {
      value: (rate) => rate,
      every: '250ms',
    });
    const injector = create();
    const rates = injector.get(Rates);
    const seen: number[] = [];
    injector.get(Slow).subscribe((rate) => seen.push(rate));

    for (const rate of [1, 2, 3]) {
      rates.publish(rate);
    }
    expect(seen).toEqual([1]);
    vi.advanceTimersByTime(250);
    expect(seen).toEqual([1, 3]);
    rates.publish(4);
    vi.advanceTimersByTime(249);
    expect(seen).toEqual([1, 3]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([1, 3, 4]);
    vi.advanceTimersByTime(1000);
    rates.publish(5);
    expect(seen).toEqual([1, 3, 4, 5]);
  });

  it('keeps the keys of its source, each with its own pace', () => {
    const Rounded = deriveTopic('rounded', [Readings], {
      value: ({ value }) => Math.round(value),
      every: '1s',
    });
    const injector = create();
    const readings = injector.get(Readings);
    const all: number[] = [];
    const ofB: number[] = [];
    injector.get(Rounded).subscribe((value) => all.push(value));
    injector.get(Rounded).subscribe((value) => ofB.push(value), { key: 'b' });

    readings.publish({ device: 'a', value: 1.1 });
    readings.publish({ device: 'b', value: 2.1 });
    readings.publish({ device: 'a', value: 3.1 });

    expect(all).toEqual([1, 2]);
    expect(ofB).toEqual([2]);
    vi.advanceTimersByTime(1000);
    expect(all).toEqual([1, 2, 3]);
    expect(ofB).toEqual([2]);
    expect(injector.get(Rounded).latest('a')).toBe(3);
  });

  it('follows its sources only while it has subscribers, and makes each value once', () => {
    const value = vi.fn((rate: number) => rate);
    const Same = deriveTopic('same', [Rates], { value, every: 100 });
    const injector = create();
    const rates = injector.get(Rates);
    const same = injector.get(Same);
    rates.publish(1);
    expect(rates.subscriberCount).toBe(0);

    const stops = [1, 2, 3].map(() => same.subscribe(() => undefined));
    expect(rates.subscriberCount).toBe(1);
    rates.publish(2);
    expect(value).toHaveBeenCalledTimes(2);

    for (const stop of stops) {
      stop();
      stop();
    }
    expect(rates.subscriberCount).toBe(0);
    expect(same.latest()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives every new subscriber the latest value if its sources do', () => {
    const Doubled = deriveTopic('doubled', [Rates], { value: (n) => n * 2 });
    const Numbers = deriveTopic('numbers', [Orders], { value: (n) => n });
    const injector = create();
    injector.get(Rates).publish(1);
    const seen: string[] = [];
    const watch = (name: string, replay?: boolean): void => {
      injector
        .get(Doubled)
        .subscribe((value) => seen.push(`${name}: ${value}`), { replay });
    };

    watch('first without', false);
    expect(seen).toEqual([]);
    watch('second');
    injector.get(Numbers).subscribe(() => undefined);
    injector.get(Orders).publish(7);
    injector.get(Numbers).subscribe((order) => seen.push(`order ${order}`));

    expect(seen).toEqual(['second: 2']);
  });

  it('logs a value that fails, and goes on with the next', () => {
    const Picky = deriveTopic('picky', [Orders], {
      value: (order) => {
        if (order === 13) {
          throw new Error('unlucky');
        }
        return order;
      },
    });
    const injector = create();
    const seen: number[] = [];
    injector.get(Picky).subscribe((order) => seen.push(order));

    for (const order of [12, 13, 14]) {
      injector.get(Orders).publish(order);
    }

    expect(seen).toEqual([12, 14]);
    expect(logs).toEqual([
      expect.objectContaining({
        message: 'A derived topic could not make its value',
        fields: {
          topic: 'picky',
          err: expect.objectContaining({ message: 'unlucky' }),
        },
      }),
    ]);
  });

  it('refuses a promise', () => {
    const Later = deriveTopic('later', [Orders], {
      value: async (order) => Promise.resolve(order),
    });
    const injector = create();
    const seen: unknown[] = [];
    injector.get(Later).subscribe((order) => seen.push(order));
    injector.get(Orders).publish(1);

    expect(seen).toEqual([]);
    expect(logs[0]?.fields['err']).toMatchObject({
      message: expect.stringContaining('not a promise'),
    });
  });

  it('runs outside the request that publishes, with inject()', () => {
    const User = new AsyncContext<string>('user');
    const Tax = new InjectionToken<number>('Tax', { factory: () => 0.2 });
    const Taxed = deriveTopic('taxed', [Orders], {
      value: (order) => ({
        tax: order * inject(Tax),
        user: User.get() ?? 'nobody',
      }),
    });
    const injector = create();
    const seen: unknown[] = [];
    User.run('ada', () => {
      injector.get(Taxed).subscribe((order) => seen.push(order));
    });
    User.run('bob', () => injector.get(Orders).publish(100));

    expect(seen).toEqual([{ tax: 20, user: 'nobody' }]);
  });

  it('can be derived from again, and watched', async () => {
    const Doubled = deriveTopic('doubled', [Orders], { value: (n) => n * 2 });
    const Labels = deriveTopic('labels', [Doubled], { value: (n) => `#${n}` });
    const injector = create();
    const watching = injector.get(Labels).watch();
    const first = watching.next();
    injector.get(Orders).publish(4);

    expect(await first).toEqual({ done: false, value: '#8' });
    await watching.return();
    expect(injector.get(Orders).subscriberCount).toBe(0);
  });

  it('is typed: no publish(), and no keys to combine', () => {
    const Quotes = deriveTopic('quotes', [Prices, Rates], {
      value: ({ amount }, rate) => amount * rate,
    });
    expectTypeOf(create().get(Quotes)).not.toHaveProperty('publish');
    expectTypeOf(create().get(Quotes).latest()).toEqualTypeOf<
      number | undefined
    >();
    // @ts-expect-error readings have keys, so there is no single latest one
    const mixed = deriveTopic('mixed', [Readings, Rates], { value: () => 1 });
    expect(mixed).toBeInstanceOf(InjectionToken);
  });
});
