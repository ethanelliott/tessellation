import {
  currentLocale,
  defineMessages,
  inject,
  Logger,
  provideCache,
  type Provider,
} from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import {
  cached,
  localized,
  type LocalizedOptions,
  notFound,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
  routes,
  sse,
} from '../index.js';
import { testClient, type TestClient } from '../testing.js';

const { t, locales } = defineMessages({
  locale: 'en',
  messages: {
    hello: 'Hello',
    missing: 'No such page',
    at: '{at, time, short}',
  },
  translations: {
    fr: { hello: 'Bonjour', missing: 'Page introuvable' },
    'pt-BR': { hello: 'Olá' },
  },
});

const AT = new Date('2026-12-24T15:04:05Z');

let handled = 0;

const greetings = routes('/', (r) => [
  r.get('/', {
    handler: async () => {
      await Promise.resolve();
      inject(Logger).info('Greeting');
      return t('hello');
    },
  }),
  r.get('/at', { handler: () => t('at', { at: AT }) }),
  r.get('/missing', {
    handler: () => {
      throw notFound(t('missing'));
    },
  }),
  r.get('/events', {
    handler: () =>
      sse((events) => {
        events.send({ data: `${currentLocale() ?? ''} ${t('hello')}` });
        events.close();
      }),
  }),
  r.get('/cached', {
    middleware: [cached({ ttl: '1m', shared: true })],
    handler: () => {
      handled += 1;
      return t('hello');
    },
  }),
]);

const apps: TestApplication[] = [];

afterEach(async () => {
  handled = 0;
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  options: Partial<LocalizedOptions> = {},
  extra: Provider[] = [],
): Promise<TestClient> {
  const app = await createTestApplication({
    providers: [
      ...extra,
      provideCache(),
      provideHttpMiddleware(localized({ locales, ...options })),
      provideRoutes(greetings),
      provideHttp(),
    ],
  });
  apps.push(app);
  return testClient(app);
}

describe('localized()', () => {
  it.each([
    [undefined, 'en', 'Hello'],
    ['fr', 'fr', 'Bonjour'],
    ['fr-CH, en;q=0.9', 'fr', 'Bonjour'],
    ['en;q=0.5, de, pt;q=0.8', 'pt-BR', 'Olá'],
    ['fr;q=0, *', 'en', 'Hello'],
    ['de', 'en', 'Hello'],
    ['%%%, fr;q=x', 'en', 'Hello'],
  ])('answers "%s" in %s', async (accept, locale, text) => {
    const client = await start();
    const response = await client.get('/', {
      headers: accept === undefined ? {} : { 'accept-language': accept },
    });

    expect(await response.text()).toBe(text);
    expect(response.headers.get('content-language')).toBe(locale);
    expect(response.headers.get('vary')).toContain('accept-language');
  });

  it('prefers what the client chose, with their time zone', async () => {
    const client = await start({
      detect: ({ request }) => {
        const locale = request.header('x-locale');
        return locale === undefined
          ? undefined
          : { locale, timeZone: 'Europe/Paris' };
      },
    });
    const get = async (path: string, locale: string): Promise<string> => {
      const response = await client.get(path, {
        headers: { 'x-locale': locale, 'accept-language': 'pt' },
      });
      return response.text();
    };

    expect(await get('/', 'fr-BE')).toBe('Bonjour');
    expect(await get('/', 'de')).toBe('Olá');
    expect(await get('/at', 'fr')).toMatch(/^16:04|^4:04/);
  });

  it('reaches errors and event streams', async () => {
    const client = await start();
    const headers = { 'accept-language': 'fr' };

    const missing = await client.get('/missing', { headers });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('Page introuvable');
    const events = await client.get('/events', { headers });
    expect(await events.text()).toContain('data: fr Bonjour');
  });

  it('keeps cached responses apart', async () => {
    const client = await start({});
    const get = async (language: string): Promise<string> => {
      const response = await client.get('/cached', {
        headers: { 'accept-language': language },
      });
      return response.text();
    };

    expect(await get('fr')).toBe('Bonjour');
    expect(await get('en')).toBe('Hello');
    expect(await get('fr-CA')).toBe('Bonjour');
    expect(handled).toBe(2);
  });
});
