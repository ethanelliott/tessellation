const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

export function elements(xml: string, name: string): string[] {
  const found = xml.matchAll(
    new RegExp(`<${name}(?: [^>]*)?>([^]*?)</${name}>`, 'g'),
  );
  return [...found].map((match) => match[1]);
}

export function textOf(xml: string, name: string): string | undefined {
  return elements(xml, name)
    .at(0)
    ?.replaceAll(/&(?:amp|lt|gt|quot|apos);/g, (entity) => ENTITIES[entity])
    .replaceAll(/&#(x[\da-f]+|\d+);/gi, (_, code: string) =>
      String.fromCodePoint(Number(code.replace(/^x/i, '0x'))),
    );
}

export function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
