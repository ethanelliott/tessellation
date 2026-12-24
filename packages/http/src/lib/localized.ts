import {
  type LocaleSettings,
  matchLocales,
  withLocale,
} from '@tessellation/core';

import { mergeVary } from './headers.js';
import type { Middleware, MiddlewareContext } from './routes.js';

type DetectedLocale = string | LocaleSettings | undefined;

export interface LocalizedOptions {
  /** The locales to answer in, such as `messages.locales`. The first is for clients that suit none. */
  locales: readonly [string, ...string[]];
  /**
   * What the client chose, such as in their profile or a cookie: a locale, or
   * one with a time zone. Without an answer that suits, the
   * `accept-language` header decides.
   */
  detect?: (
    context: MiddlewareContext,
  ) => DetectedLocale | Promise<DetectedLocale>;
}

const MAX_RANGES = 20;

/**
 * Sets the locale of each request, which `t()` and `currentLocale()` use:
 * the one `detect` finds, or the best for the client's `accept-language`.
 * Responses say which in `content-language`.
 *
 * @example
 * ```ts
 * provideHttpMiddleware(
 *   localized({
 *     locales: shop.locales,
 *     detect: ({ request }) => request.cookies['locale'],
 *   }),
 * );
 * ```
 */
export function localized({ locales, detect }: LocalizedOptions): Middleware {
  const [fallback] = locales;
  return async (context, next) => {
    const detected = await detect?.(context);
    const { locale: chosen, timeZone } =
      typeof detected === 'string' ? { locale: detected } : (detected ?? {});
    const locale =
      (chosen === undefined ? undefined : matchLocales(chosen, locales)[0]) ??
      accepted(context.request.header('accept-language'), locales) ??
      fallback;
    const reply = await withLocale({ locale, timeZone }, next);
    return reply
      .header('content-language', reply.headers['content-language'] ?? locale)
      .header('vary', mergeVary(reply.headers['vary'], 'accept-language'));
  };
}

function accepted(
  header: string | undefined,
  locales: readonly string[],
): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  return header
    .split(',', MAX_RANGES)
    .map(parseRange)
    .filter(({ quality }) => quality > 0)
    .toSorted((a, b) => b.quality - a.quality)
    .map(({ range }) => matchLocales(range, locales).at(0))
    .find((locale) => locale !== undefined);
}

function parseRange(text: string): { range: string; quality: number } {
  const [range = '', ...params] = text.split(';').map((part) => part.trim());
  const quality = params.find((param) => /^q=/i.test(param))?.slice(2);
  return { range, quality: quality === undefined ? 1 : Number(quality) };
}
