import { describe, expect, it } from 'vitest';

import {
  InjectionToken,
  Injector,
  provide,
  type ProvidedIn,
} from '../../index.js';

const PORT = new InjectionToken<number>('PORT');
const PLUGINS = new InjectionToken<string[]>('PLUGINS');

abstract class Clock {
  static readonly providedIn: ProvidedIn = null;
  abstract now(): number;
}

class FixedClock extends Clock {
  now(): number {
    return 1;
  }
}

describe('provide', () => {
  it('creates providers the injector understands', () => {
    const injector = Injector.create({
      providers: [
        provide(PORT, { useValue: 8080 }),
        provide(Clock, { useClass: FixedClock }),
        provide(PLUGINS, { useValue: 'a', multi: true }),
        provide(PLUGINS, { useFactory: () => 'b', multi: true }),
      ],
    });

    expect(injector.get(PORT)).toBe(8080);
    expect(injector.get(Clock)).toBeInstanceOf(FixedClock);
    expect(injector.get(PLUGINS)).toEqual(['a', 'b']);
  });

  it('supports useExisting', () => {
    const ALIAS = new InjectionToken<number>('ALIAS');
    const injector = Injector.create({
      providers: [
        provide(PORT, { useValue: 1 }),
        provide(ALIAS, { useExisting: PORT }),
      ],
    });

    expect(injector.get(ALIAS)).toBe(1);
  });

  // eslint-disable-next-line vitest/expect-expect -- the @ts-expect-error lines are the assertions.
  it('type-checks values against the token', () => {
    // @ts-expect-error a string is not a number
    provide(PORT, { useValue: '8080' });
    // @ts-expect-error the factory returns the wrong type
    provide(PORT, { useFactory: () => 'nope' });
    // @ts-expect-error the class does not extend Clock
    provide(Clock, { useClass: class {} });
    // @ts-expect-error an alias must have the same type
    provide(PORT, { useExisting: PLUGINS });
    // @ts-expect-error multi providers supply one element, not the array
    provide(PLUGINS, { useValue: ['a'], multi: true });
    // @ts-expect-error a non-array token cannot be multi
    provide(PORT, { useValue: 1, multi: true });

    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- shows a structural stand-in type-checks.
    provide(Clock, { useValue: { now: () => 2 } });
  });
});
