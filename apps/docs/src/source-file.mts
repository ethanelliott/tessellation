import { headingOf, type Line, linesOf, Slugs } from './markdown.mts';

export interface SourceLine extends Line {
  readonly slug: string | undefined;
}

interface SourceSection {
  readonly title: string;
  readonly lines: readonly SourceLine[];
}

export interface SourceFile {
  readonly path: string;
  readonly sections: readonly SourceSection[];
}

export function sourceFile(path: string, markdown: string): SourceFile {
  const slugs = new Slugs();
  const sections: { title: string; lines: SourceLine[] }[] = [
    { title: '', lines: [] },
  ];
  for (const line of linesOf(markdown)) {
    const heading = headingOf(line);
    if (heading?.level === 2) {
      sections.push({ title: heading.text, lines: [] });
    }
    const slug = heading && slugs.next(heading.text);
    sections.at(-1)?.lines.push({ ...line, slug });
  }
  return { path, sections };
}
