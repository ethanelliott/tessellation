import type { LocaleSettings } from './locale.js';
import type { MessageValue } from './message-types.js';

type Formatter = (value: MessageValue, settings: LocaleSettings) => string;

interface Slot {
  readonly name: string;
  readonly format: Formatter;
}

export interface CompiledText {
  readonly names: readonly string[];
  readonly format: (
    params: Readonly<Record<string, MessageValue>>,
    settings: LocaleSettings,
  ) => string;
}

const PLACEHOLDER = /\{\s*(\w+)\s*(?:,\s*(\w+)\s*(?:,\s*([^{}]*?)\s*)?)?\}/g;
const DATE_STYLES = ['short', 'medium', 'long', 'full'] as const;
const NUMBER_STYLES = new Map<string | undefined, Intl.NumberFormatOptions>([
  [undefined, {}],
  ['integer', { maximumFractionDigits: 0 }],
  ['percent', { style: 'percent' }],
]);
const MAX_LOCALES = 100;

export function compileText(text: string): CompiledText {
  const parts: (Slot | string)[] = [];
  let end = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    parts.push(literal(text.slice(end, match.index)), slotOf(match));
    end = match.index + match[0].length;
  }
  parts.push(literal(text.slice(end)));
  const slots = parts.filter((part) => typeof part !== 'string');
  return {
    names: [...new Set(slots.map(({ name }) => name))],
    format: (params, settings) =>
      parts
        .map((part) =>
          typeof part === 'string' ? part : fill(part, params, settings),
        )
        .join(''),
  };
}

function literal(text: string): string {
  const brace = /[{}]/.exec(text);
  if (brace !== null) {
    throw new Error(
      `it has a "${brace[0]}" that is not part of a placeholder such as {name}. Pass a brace as a parameter`,
    );
  }
  return text;
}

function slotOf(match: RegExpExecArray): Slot {
  const [text, name] = match;
  const type = match.at(2);
  const style = match.at(3);
  const format = type === undefined ? plain : formatterOf(type, style);
  if (format === undefined) {
    throw new Error(
      `it has the unknown format ${text}. Use number, date or time, and for number the style integer, percent or ::currency/EUR, or for dates ${DATE_STYLES.join(', ')}`,
    );
  }
  return { name, format };
}

function fill(
  { name, format }: Slot,
  params: Readonly<Record<string, MessageValue>>,
  settings: LocaleSettings,
): string {
  if (!Object.hasOwn(params, name)) {
    throw new Error(`it needs the parameter "${name}"`);
  }
  return format(params[name], settings);
}

function plain(value: MessageValue, settings: LocaleSettings): string {
  if (typeof value === 'string') {
    return value;
  }
  return (value instanceof Date ? dateAndTime : number)(value, settings);
}

const number = numberFormatter({});
const dateAndTime = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
const pluralRules = perLocale(({ locale }) => new Intl.PluralRules(locale));

export function pluralForm(
  count: number,
  settings: LocaleSettings,
): Intl.LDMLPluralRule {
  return pluralRules(settings).select(count);
}

function formatterOf(type: string, style?: string): Formatter | undefined {
  if (type === 'number') {
    const options = numberOptions(style);
    return options && numberFormatter(options);
  }
  const length = DATE_STYLES.find((name) => name === (style ?? 'medium'));
  if (length === undefined) {
    return undefined;
  }
  if (type === 'date') {
    return dateFormatter({ dateStyle: length });
  }
  return type === 'time' ? dateFormatter({ timeStyle: length }) : undefined;
}

function numberOptions(style?: string): Intl.NumberFormatOptions | undefined {
  const currency = /^::currency\/([A-Z]{3})$/.exec(style ?? '')?.[1];
  if (currency !== undefined) {
    return { style: 'currency', currency };
  }
  return NUMBER_STYLES.get(style);
}

function numberFormatter(options: Intl.NumberFormatOptions): Formatter {
  const formats = perLocale(
    ({ locale }) => new Intl.NumberFormat(locale, options),
  );
  return (value, settings) => formats(settings).format(Number(value));
}

function dateFormatter(options: Intl.DateTimeFormatOptions): Formatter {
  const formats = perLocale(
    ({ locale, timeZone = 'UTC' }) =>
      new Intl.DateTimeFormat(locale, { ...options, timeZone }),
  );
  return (value, settings) => formats(settings).format(new Date(value));
}

function perLocale<T>(
  create: (settings: LocaleSettings) => T,
): (settings: LocaleSettings) => T {
  const formats = new Map<string, T>();
  return (settings) => {
    const key = `${settings.locale} ${settings.timeZone ?? ''}`;
    let format = formats.get(key);
    if (format === undefined) {
      if (formats.size === MAX_LOCALES) {
        formats.clear();
      }
      format = create(settings);
      formats.set(key, format);
    }
    return format;
  };
}
