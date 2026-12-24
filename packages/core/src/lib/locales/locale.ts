import { AsyncContext } from '../context/async-context.js';

/** The language and region text is written for, and the time zone of its times. */
export interface LocaleSettings {
  /** A BCP 47 tag, such as `fr` or `pt-BR`. */
  readonly locale: string;
  /** An IANA time zone, such as `Europe/Paris`. Defaults to UTC. */
  readonly timeZone?: string | undefined;
}

const LocaleContext = new AsyncContext<LocaleSettings>('locale');

/**
 * Runs `fn` with `locale` as the language of `t()`, across awaits. In HTTP,
 * `localized()` does this for each request.
 *
 * ```ts
 * await withLocale(user.locale, () => inject(Mailer).send(welcome(user)));
 * ```
 */
export function withLocale<R>(locale: string | LocaleSettings, fn: () => R): R {
  const settings = typeof locale === 'string' ? { locale } : locale;
  const [tag] = Intl.getCanonicalLocales(settings.locale);
  return LocaleContext.run({ ...settings, locale: tag }, fn);
}

/** The locale of the enclosing `withLocale()`, if any. */
export function currentLocale(): string | undefined {
  return LocaleContext.get()?.locale;
}

export function currentLocaleSettings(): LocaleSettings | undefined {
  return LocaleContext.get();
}
