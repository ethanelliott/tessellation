import { currentLocaleSettings, type LocaleSettings } from './locale.js';
import { matchLocales } from './match-locale.js';
import {
  type CompiledText,
  compileText,
  pluralForm,
} from './message-format.js';
import type {
  Message,
  MessageCatalog,
  MessageValue,
  ParamsArgument,
  Translation,
} from './message-types.js';

/** The messages and translations given to `defineMessages()`. */
export interface MessagesOptions<M extends MessageCatalog> {
  /** The language of `messages`, such as `en`. */
  readonly locale: string;
  readonly messages: M;
  /** Translations by locale. A message that one leaves out is shown in the source language. */
  readonly translations?: Readonly<Record<string, Translation<M>>>;
}

/** Messages in several languages, from `defineMessages()`. */
export interface Messages<M extends MessageCatalog> {
  /** The locales there are messages for, the source language first. */
  readonly locales: readonly [string, ...string[]];
  /** The message `key` in the language of `withLocale()`, or else the source language, with its parameters filled in. */
  t: <const Key extends keyof M & string>(
    key: Key,
    ...params: ParamsArgument<M[Key]>
  ) => string;
  /** The keys that each translation leaves out, for a test to check. */
  missing: () => Record<string, string[]>;
}

type Compiled = ReadonlyMap<string, CompiledMessage>;
type Params = Readonly<Record<string, MessageValue>>;

interface CompiledMessage {
  readonly names: readonly string[];
  readonly plural: boolean;
  readonly format: (params: Params, settings: LocaleSettings) => string;
}

const MAX_CHOICES = 100;

/**
 * Defines messages and their translations. Placeholders take parameters,
 * checked by the compiler: `{name}`, or with a format from ICU,
 * `{total, number, ::currency/EUR}`, `{share, number, percent}`,
 * `{day, date, long}` or `{at, time, short}`. Give plural forms for a
 * message that depends on `count`.
 *
 * ```ts
 * const shop = defineMessages({
 *   locale: 'en',
 *   messages: {
 *     welcome: 'Welcome, {name}!',
 *     cart: { '=0': 'Your cart is empty', one: '{count} item', other: '{count} items' },
 *   },
 *   translations: {
 *     fr: {
 *       welcome: 'Bienvenue, {name} !',
 *       cart: { one: '{count} article', other: '{count} articles' },
 *     },
 *   },
 * });
 *
 * shop.t('welcome', { name: 'Ada' });
 * withLocale('fr', () => shop.t('cart', { count: 3 })); // 3 articles
 * ```
 */
export function defineMessages<const M extends MessageCatalog>({
  locale,
  messages,
  translations = {},
}: MessagesOptions<M>): Messages<M> {
  const source = compileCatalog(locale, messages);
  const translated = Object.entries(translations).map(
    ([name, translation]): [string, Compiled] => {
      const catalog = compileCatalog(name, translation);
      checkAgainst(source, catalog, name);
      return [name, catalog];
    },
  );
  const find = finder(new Map([[locale, source], ...translated]), locale);

  return {
    locales: [locale, ...translated.map(([name]) => name)],
    t: (key, ...[params = {}]) => {
      const settings = currentLocaleSettings() ?? { locale };
      const found = find(settings.locale, key);
      try {
        return found.message.format(params, {
          ...settings,
          locale: found.readAs,
        });
      } catch (error) {
        throw problem(found.catalog, key, error);
      }
    },
    missing: () =>
      Object.fromEntries(
        translated
          .map(([name, catalog]): [string, string[]] => [
            name,
            [...source.keys()].filter((key) => !catalog.has(key)),
          ])
          .filter(([, keys]) => keys.length > 0),
      ),
  };
}

interface Found {
  readonly catalog: string;
  readonly readAs: string;
  readonly message: CompiledMessage;
}

function finder(
  catalogs: ReadonlyMap<string, Compiled>,
  source: string,
): (wanted: string, key: string) => Found {
  const choices = new Map<string, string[]>();
  const suited = (wanted: string): string[] => {
    let choice = choices.get(wanted);
    if (choice === undefined) {
      if (choices.size === MAX_CHOICES) {
        choices.clear();
      }
      choice = matchLocales(wanted, [...catalogs.keys()]);
      choices.set(wanted, choice);
    }
    return choice;
  };
  return (wanted, key) => {
    for (const catalog of suited(wanted)) {
      const message = catalogs.get(catalog)?.get(key);
      if (message !== undefined) {
        return { catalog, readAs: wanted, message };
      }
    }
    const message = catalogs.get(source)?.get(key);
    if (message === undefined) {
      throw new Error(`There is no message "${key}".`);
    }
    return { catalog: source, readAs: source, message };
  };
}

function compileCatalog(
  locale: string,
  catalog: Readonly<Record<string, Message | undefined>>,
): Compiled {
  checkLocale(locale);
  const compiled = new Map<string, CompiledMessage>();
  for (const [key, message] of Object.entries(catalog)) {
    if (message !== undefined) {
      try {
        compiled.set(key, compileMessage(message, locale));
      } catch (error) {
        throw problem(locale, key, error);
      }
    }
  }
  return compiled;
}

function checkLocale(locale: string): void {
  try {
    Intl.getCanonicalLocales(locale);
  } catch (error) {
    throw new Error(
      `"${locale}" is not a locale. Use a tag such as en or pt-BR.`,
      { cause: error },
    );
  }
}

function compileMessage(message: Message, locale: string): CompiledMessage {
  if (typeof message === 'string') {
    return { ...compileText(message), plural: false };
  }
  const forms = new Map<string, CompiledText>();
  for (const [form, text] of Object.entries(message)) {
    checkForm(form, locale);
    if (text !== undefined) {
      forms.set(form, compileText(text));
    }
  }
  const other = forms.get('other');
  if (other === undefined) {
    throw new Error('it needs the plural form "other"');
  }
  return {
    names: [...new Set([...forms.values()].flatMap(({ names }) => names))],
    plural: true,
    format: (params, settings) => {
      const count = Number(params['count']);
      if (Number.isNaN(count)) {
        throw new TypeError('it needs the number "count"');
      }
      const form =
        forms.get(`=${count}`) ??
        forms.get(pluralForm(count, { locale })) ??
        other;
      return form.format(params, settings);
    },
  };
}

const EXACT_FORM = /^=\d+$/;
const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

function checkForm(form: string, locale: string): void {
  if (EXACT_FORM.test(form)) {
    return;
  }
  if (!PLURAL_FORMS.has(form)) {
    throw new Error(
      `it has the unknown plural form "${form}". Use ${[...PLURAL_FORMS].join(', ')} or an exact number such as =0`,
    );
  }
  const used = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  if (!used.some((category) => category === form)) {
    throw new Error(
      `it has the plural form "${form}", which ${locale} does not use. It has ${used.join(', ')}`,
    );
  }
}

function checkAgainst(
  source: Compiled,
  translation: Compiled,
  locale: string,
): void {
  for (const [key, { names, plural }] of translation) {
    const original = source.get(key);
    if (original === undefined) {
      throw problem(locale, key, 'there is no such message in the source');
    }
    const known = new Set([
      ...original.names,
      ...(original.plural ? ['count'] : []),
    ]);
    const unknown = [...names, ...(plural ? ['count'] : [])].find(
      (name) => !known.has(name),
    );
    if (unknown !== undefined) {
      throw problem(
        locale,
        key,
        `it uses the parameter "${unknown}", which the source does not have`,
      );
    }
  }
}

function problem(locale: string, key: string, reason: unknown): Error {
  const text = reason instanceof Error ? reason.message : String(reason);
  return new Error(`The ${locale} message "${key}" cannot be used: ${text}.`, {
    cause: reason,
  });
}
