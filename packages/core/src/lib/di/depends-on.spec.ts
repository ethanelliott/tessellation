import { describe, expect, it } from 'vitest';

import { dependsOn } from './depends-on.js';
import { Injector } from './injector.js';
import { missingProvider } from './missing-provider.js';
import { provide } from './provide.js';
import { InjectionToken } from './token.js';

const SETTINGS = new InjectionToken<string>('SETTINGS', {
  hint: 'Add provideSearch().',
});

class Search {
  readonly created = true;
}
dependsOn(Search, SETTINGS);

abstract class Clock {
  abstract now(): number;
}

const CLIENT = dependsOn(
  new InjectionToken('CLIENT', { factory: () => 'client' }),
  Search,
);

function injector(...settings: string[]): Injector {
  return Injector.create({
    providers: settings.map((useValue) => provide(SETTINGS, { useValue })),
  });
}

describe('has()', () => {
  it('knows what is provided, here or in a parent', () => {
    const parent = injector('a');
    const child = Injector.create({ parent });
    expect(parent.has(SETTINGS)).toBe(true);
    expect(child.has(SETTINGS)).toBe(true);
    expect(injector().has(SETTINGS)).toBe(false);
  });

  it('knows what the root injector creates by itself, without creating it', () => {
    let created = 0;
    class Plain {
      readonly count = (created += 1);
    }
    expect(injector().has(Plain)).toBe(true);
    expect(injector().has(Clock)).toBe(false);
    expect(created).toBe(0);
  });

  it('is false for what depends on something missing', () => {
    expect(injector().has(CLIENT)).toBe(false);
    expect(injector('a').has(CLIENT)).toBe(true);
  });

  it('takes a replacement as it is', () => {
    const replaced = Injector.create({
      providers: [provide(Search, { useValue: { created: true } })],
    });
    expect(replaced.has(CLIENT)).toBe(true);
  });
});

describe('missingProvider()', () => {
  it('names the token at the bottom, and how to provide it', () => {
    expect(missingProvider(injector(), CLIENT)).toEqual({
      token: SETTINGS,
      fix: 'Add provideSearch().',
    });
    expect(missingProvider(injector('a'), CLIENT)).toBe(undefined);
  });

  it('knows functions and objects that inject', () => {
    const search = dependsOn(() => 'found', SETTINGS);
    const index = dependsOn({ find: () => 'found' }, SETTINGS);
    for (const user of [search, index]) {
      expect(missingProvider(injector(), user)?.token).toBe(SETTINGS);
      expect(missingProvider(injector('a'), user)).toBe(undefined);
    }
  });

  it('suggests something for a token without a hint', () => {
    const PORT = new InjectionToken<number>('PORT');
    expect(missingProvider(injector(), PORT)?.fix).toBe(
      'List a provider for PORT in providers.',
    );
    expect(missingProvider(injector(), Clock)?.fix).toContain(
      'list an implementation in providers',
    );
  });
});
