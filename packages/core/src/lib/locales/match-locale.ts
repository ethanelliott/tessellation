/**
 * The locales of `available` that suit a reader of `wanted`, best first: the
 * same one, then the language without the region, then the language of
 * another region. One written in another script does not suit, so
 * `zh-Hant` does not get `zh-Hans`. Empty when `wanted` is not a locale.
 *
 * ```ts
 * matchLocales('pt-BR', ['en', 'pt']); // ['pt']
 * ```
 */
export function matchLocales(
  wanted: string,
  available: readonly string[],
): string[] {
  const reader = parsed(wanted);
  if (reader === undefined) {
    return [];
  }
  return available
    .map((locale) => ({ locale, score: scoreOf(reader, parsed(locale)) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map(({ locale }) => locale);
}

function parsed(tag: string): Intl.Locale | undefined {
  try {
    return new Intl.Locale(tag);
  } catch (error) {
    if (error instanceof RangeError) {
      return undefined;
    }
    throw error;
  }
}

function scoreOf(
  wanted: Intl.Locale,
  offered: Intl.Locale | undefined,
): number {
  if (offered === undefined) {
    return 0;
  }
  if (offered.baseName === wanted.baseName) {
    return 4;
  }
  const full = wanted.maximize();
  const other = offered.maximize();
  if (full.language !== other.language || full.script !== other.script) {
    return 0;
  }
  if (full.region === other.region) {
    return 3;
  }
  return offered.region === undefined ? 2 : 1;
}
