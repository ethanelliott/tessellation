const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^(#{1,6}) (.+)$/;

export interface Line {
  readonly text: string;
  readonly code: boolean;
}

export interface Heading {
  readonly level: number;
  readonly text: string;
}

export function linesOf(markdown: string): Line[] {
  let fence: string | undefined;
  return markdown.split('\n').map((text) => {
    const marker = FENCE.exec(text)?.[1];
    if (fence === undefined) {
      fence = marker;
      return { text, code: marker !== undefined };
    }
    if (marker?.startsWith(fence) === true) {
      fence = undefined;
    }
    return { text, code: true };
  });
}

export function headingOf({ text, code }: Line): Heading | undefined {
  const match = code ? null : HEADING.exec(text);
  return match === null
    ? undefined
    : { level: match[1].length, text: match[2] };
}

function slugOf(heading: string): string {
  return heading
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\p{M}\p{Pc}\- ]/gu, '')
    .replaceAll(' ', '-');
}

export class Slugs {
  private readonly seen = new Map<string, number>();

  next(heading: string): string {
    const slug = slugOf(heading);
    const count = this.seen.get(slug) ?? 0;
    this.seen.set(slug, count + 1);
    return count === 0 ? slug : `${slug}-${count}`;
  }
}

export function summaryOf(lines: readonly Line[]): string {
  const start = lines.findIndex(
    ({ text, code }) => !code && /^(?:- )?[\p{L}`[*]/u.test(text),
  );
  const rest = lines.slice(Math.max(start, 0)).map(({ text }) => text);
  const end = rest.findIndex(
    (text, index) => text === '' || (index > 0 && text.startsWith('- ')),
  );
  return rest
    .slice(0, end === -1 ? undefined : end)
    .map((text) => text.replace(/^- /, '').trim())
    .join(' ')
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[`*]/g, '')
    .replace(/:$/, '.');
}
