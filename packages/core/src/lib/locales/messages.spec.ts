import { describe, expect, expectTypeOf, it } from 'vitest';

import { currentLocale, withLocale } from './locale.js';
import { matchLocales } from './match-locale.js';
import type { MessageParams } from './message-types.js';
import { defineMessages } from './messages.js';

const AT = new Date('2026-12-24T15:04:05Z');

const shop = defineMessages({
  locale: 'en',
  messages: {
    welcome: 'Welcome, {name}!',
    cart: {
      '=0': 'Nothing in your cart',
      one: '{count} item for {name}',
      other: '{count} items for {name}',
    },
    total: 'Total {total, number, ::currency/EUR} ({tax, number, percent})',
    due: 'Due {day, date, long} at {day, time, short}',
    plain: 'Made at {at}: {size}',
    help: 'Help',
  },
  translations: {
    fr: {
      welcome: 'Bienvenue, {name} !',
      cart: { one: '{count} article', other: '{count} articles' },
      total: 'Total {total, number, ::currency/EUR}',
      due: 'Dû le {day, date, long} à {day, time, short}',
    },
    'fr-CA': { welcome: 'Bienvenue, {name}!' },
    pl: {
      cart: {
        one: '{count} rzecz',
        few: '{count} rzeczy',
        many: '{count} rzeczy (wiele)',
        other: '{count} rzeczy (inne)',
      },
    },
    ja: { cart: '{count}点' },
  },
});

const spaced = (text: string): string => text.replaceAll(/\s/g, ' ');

describe('defineMessages()', () => {
  it('fills in parameters, in the source language by default', () => {
    expect(shop.t('welcome', { name: 'Ada' })).toBe('Welcome, Ada!');
    expect(shop.t('help')).toBe('Help');
    expect(shop.t('total', { total: 1234.5, tax: 0.2 })).toBe(
      'Total €1,234.50 (20%)',
    );
    expect(spaced(shop.t('due', { day: AT }))).toBe(
      'Due December 24, 2026 at 3:04 PM',
    );
    expect(spaced(shop.t('plain', { at: AT, size: 1200 }))).toBe(
      'Made at Dec 24, 2026, 3:04 PM: 1,200',
    );
  });

  it('uses the language of the locale, and its way of writing values', () => {
    withLocale({ locale: 'fr', timeZone: 'Europe/Paris' }, () => {
      expect(shop.t('welcome', { name: 'Ada' })).toBe('Bienvenue, Ada !');
      expect(spaced(shop.t('total', { total: 1234.5, tax: 0.2 }))).toBe(
        'Total 1 234,50 €',
      );
      expect(shop.t('due', { day: AT })).toBe('Dû le 24 décembre 2026 à 16:04');
    });
  });

  it('chooses plural forms by the rules of the language', () => {
    const items = (locale: string, counts: number[]): string[] =>
      withLocale(locale, () =>
        counts.map((count) => shop.t('cart', { count, name: 'Ada' })),
      );

    expect(items('en', [0, 1, 1200])).toEqual([
      'Nothing in your cart',
      '1 item for Ada',
      '1,200 items for Ada',
    ]);
    expect(items('fr', [0, 1.5, 2])).toEqual([
      '0 article',
      '1,5 article',
      '2 articles',
    ]);
    expect(items('pl', [1, 3, 5, 22])).toEqual([
      '1 rzecz',
      '3 rzeczy',
      '5 rzeczy (wiele)',
      '22 rzeczy',
    ]);
    expect(items('ja', [2])).toEqual(['2点']);
  });

  it('falls back from region to language to the source language', () => {
    withLocale('fr-CA', () => {
      expect(shop.t('welcome', { name: 'Ada' })).toBe('Bienvenue, Ada!');
      expect(shop.t('cart', { count: 2, name: 'Ada' })).toBe('2 articles');
      expect(shop.t('help')).toBe('Help');
    });
    withLocale('de', () => {
      expect(shop.t('total', { total: 1234.5, tax: 0.2 })).toContain(
        '€1,234.50',
      );
    });
  });

  it('keeps the locale across awaits', async () => {
    const text = await withLocale('FR-ca', async () => {
      await Promise.resolve();
      return `${currentLocale() ?? ''} ${shop.t('welcome', { name: 'Ada' })}`;
    });

    expect(text).toBe('fr-CA Bienvenue, Ada!');
    expect(currentLocale()).toBeUndefined();
    expect(() => withLocale('not a locale', () => 1)).toThrow(RangeError);
  });

  it('says what each translation leaves out', () => {
    expect(shop.locales).toEqual(['en', 'fr', 'fr-CA', 'pl', 'ja']);
    expect(shop.missing()).toEqual({
      fr: ['plain', 'help'],
      'fr-CA': ['cart', 'total', 'due', 'plain', 'help'],
      pl: ['welcome', 'total', 'due', 'plain', 'help'],
      ja: ['welcome', 'total', 'due', 'plain', 'help'],
    });
  });

  it('checks parameters when compiling', () => {
    expectTypeOf<
      MessageParams<'Hi { name }, {n, number, integer}'>
    >().toEqualTypeOf<{
      readonly name: Date | number | string;
      readonly n: number;
    }>();
    // @ts-expect-error a parameter is missing.
    expect(() => shop.t('welcome')).toThrow(
      'The en message "welcome" cannot be used: it needs the parameter "name".',
    );
    // @ts-expect-error the total is a number.
    expect(shop.t('total', { total: '1', tax: 0 })).toContain('€1.00');
    // @ts-expect-error there is no such message.
    expect(() => shop.t('nothing')).toThrow('There is no message "nothing".');
    // @ts-expect-error plural forms need a count.
    expect(() => shop.t('cart', { name: 'Ada' })).toThrow('the number "count"');
  });

  it('takes messages whose types are not known', () => {
    const loaded: Record<string, string> = { hello: 'Hello, {name}' };
    const messages = defineMessages({ locale: 'en', messages: loaded });

    expect(messages.t('hello', { name: 'Ada' })).toBe('Hello, Ada');
  });

  it.each([
    [{ a: 'Hi {name' }, 'it has a "{" that is not part of a placeholder'],
    [{ a: 'Hi {n, spellout}' }, 'it has the unknown format {n, spellout}'],
    [{ a: '{n, number, wide}' }, 'it has the unknown format'],
    [{ a: { other: 'x', few: 'y' } }, 'the plural form "few", which en does'],
    [{ a: { other: 'x', some: 'y' } }, 'the unknown plural form "some"'],
  ])('refuses %j', (messages, reason) => {
    expect(() => defineMessages({ locale: 'en', messages })).toThrow(reason);
  });

  it('refuses translations that do not fit the source', () => {
    const translating =
      (translation: Record<string, string>, locale = 'fr') =>
      (): unknown =>
        defineMessages<Record<string, string>>({
          locale: 'en',
          messages: { a: 'Hi {name}' },
          translations: { [locale]: translation },
        });

    expect(translating({ b: 'Salut' })).toThrow(
      'The fr message "b" cannot be used: there is no such message',
    );
    expect(translating({ a: 'Salut {nom}' })).toThrow(
      'it uses the parameter "nom", which the source does not have',
    );
    expect(translating({}, 'french!')).toThrow('"french!" is not a locale');
  });
});

describe('matchLocales()', () => {
  it.each([
    ['fr', ['en', 'fr-CA', 'fr'], ['fr', 'fr-CA']],
    ['fr-CA', ['en', 'fr', 'fr-CA'], ['fr-CA', 'fr']],
    ['en-GB', ['en-AU', 'en-US', 'fr'], ['en-AU', 'en-US']],
    ['zh-TW', ['zh', 'zh-HK', 'zh-Hant'], ['zh-Hant', 'zh-HK']],
    ['zh-CN', ['zh-TW', 'zh'], ['zh']],
    ['*', ['en'], []],
    ['de', ['en', '!'], []],
  ])('finds what suits %s in %j', (wanted, available, expected) => {
    expect(matchLocales(wanted, available)).toEqual(expected);
  });
});
