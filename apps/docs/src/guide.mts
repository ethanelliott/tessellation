import type { PageSource } from './contents.mts';
import { type Destinations, rewriteLinks } from './links.mts';
import { headingOf, linesOf, Slugs, summaryOf } from './markdown.mts';
import type { SourceFile, SourceLine } from './source-file.mts';

export interface Page {
  readonly path: string;
  readonly markdown: string;
}

export interface Guide {
  readonly pages: readonly Page[];
  readonly problems: readonly string[];
}

interface Draft {
  readonly source: PageSource;
  readonly lines: readonly SourceLine[];
}

export function guideOf(
  contents: readonly PageSource[],
  files: ReadonlyMap<string, SourceFile>,
  exists: (path: string) => boolean,
): Guide {
  const problems = misplacedSections(contents, files);
  const drafts = contents.map((source) => draftOf(source, files));
  const destinations = destinationsOf(drafts);
  const pages = drafts.map(({ source, lines }) => ({
    path: source.path,
    markdown: render(source, lines, (text) =>
      rewriteLinks(text, {
        file: source.file,
        path: source.path,
        destinations,
        exists,
        problems,
      }),
    ),
  }));
  return { pages, problems };
}

export function brokenHomeLinks(
  home: string,
  pages: readonly Page[],
): string[] {
  const targets = new Set(pages.flatMap(targetsOf));
  return [...home.matchAll(/href="\.\/([^"]+)"/g)]
    .map(([, target = '']) => target)
    .filter((target) => !targets.has(target))
    .map((target) => `The home page links to ${target}, which does not exist.`);
}

function targetsOf({ path, markdown }: Page): string[] {
  const slugs = new Slugs();
  const anchors = linesOf(markdown).flatMap((line) => {
    const heading = headingOf(line);
    return heading === undefined ? [] : [slugs.next(heading.text)];
  });
  return [path, ...anchors.map((anchor) => `${path}#${anchor}`)];
}

function misplacedSections(
  contents: readonly PageSource[],
  files: ReadonlyMap<string, SourceFile>,
): string[] {
  const problems: string[] = [];
  for (const file of files.values()) {
    const pages = contents.filter(({ file: from }) => from === file.path);
    const titles = file.sections.map(({ title }) => title);
    const placed = pages.flatMap(({ sections }) => sections ?? titles);
    for (const title of titles.filter((name) => !placed.includes(name))) {
      problems.push(
        `${file.path}: the section "${title}" is on no page. Add it to apps/docs/src/contents.mts.`,
      );
    }
    for (const title of placed.filter((name) => !titles.includes(name))) {
      problems.push(
        `${file.path} has no section "${title}", which apps/docs/src/contents.mts names.`,
      );
    }
    for (const title of titles.filter(
      (name) => placed.indexOf(name) !== placed.lastIndexOf(name),
    )) {
      problems.push(`${file.path}: "${title}" is on more than one page.`);
    }
  }
  return problems;
}

function draftOf(
  source: PageSource,
  files: ReadonlyMap<string, SourceFile>,
): Draft {
  const sections = files.get(source.file)?.sections ?? [];
  const chosen =
    source.sections?.flatMap((name) =>
      sections.filter(({ title }) => title === name),
    ) ?? sections;
  const lines = chosen.flatMap((section) =>
    section.title === source.title
      ? section.lines.map(promoted)
      : section.lines,
  );
  return { source, lines };
}

function promoted(line: SourceLine): SourceLine {
  const heading = headingOf(line);
  return heading === undefined || heading.level === 1
    ? line
    : { ...line, text: line.text.slice(1) };
}

function destinationsOf(drafts: readonly Draft[]): Destinations {
  const destinations = new Map<string, string>();
  for (const { source, lines } of drafts) {
    const { file, path, title } = source;
    const slugs = new Slugs();
    slugs.next(title);
    for (const line of lines) {
      const heading = headingOf(line);
      if (heading === undefined) {
        continue;
      }
      const anchor = heading.level === 1 ? '' : `#${slugs.next(heading.text)}`;
      destinations.set(`${file}#${line.slug ?? ''}`, `/${path}${anchor}`);
    }
    if (!destinations.has(file)) {
      destinations.set(file, `/${path}`);
    }
  }
  return destinations;
}

function render(
  { title, file }: PageSource,
  lines: readonly SourceLine[],
  prose: (text: string) => string,
): string {
  const body = lines.filter((line) => headingOf(line)?.level !== 1);
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(summaryOf(body))}`,
    `source: ${file}`,
    '---',
    '',
    `# ${title}`,
    '',
    ...body.map(({ text, code }) => (code ? text : prose(text))),
  ].join('\n');
}
