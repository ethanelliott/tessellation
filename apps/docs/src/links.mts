import { posix } from 'node:path';

export const REPOSITORY = 'https://github.com/ethanelliott/tessellation';

export type Destinations = ReadonlyMap<string, string>;

interface LinkContext {
  readonly file: string;
  readonly path: string;
  readonly destinations: Destinations;
  readonly exists: (path: string) => boolean;
  readonly problems: string[];
}

const LINK = /\]\(([^)\s]+)\)/g;
const ABSOLUTE = /^[a-z]+:/;

export function rewriteLinks(text: string, context: LinkContext): string {
  return text.replaceAll(LINK, (_, target: string) =>
    ABSOLUTE.test(target)
      ? `](${target})`
      : `](${destinationOf(target, context)})`,
  );
}

function destinationOf(
  target: string,
  { file, path, destinations, exists, problems }: LinkContext,
): string {
  const [relative, anchor] = target.split('#');
  const named =
    relative === '' ? file : posix.join(posix.dirname(file), relative);
  const readme = posix.join(named, 'README.md');
  const linked = destinations.has(readme) ? readme : named;
  const found = destinations.get(
    target.includes('#') ? `${linked}#${anchor}` : linked,
  );
  if (found !== undefined) {
    return found.startsWith(`/${path}#`) ? found.slice(path.length + 1) : found;
  }
  if (destinations.has(linked) || !exists(named)) {
    problems.push(`${file} links to ${target}, which does not exist.`);
  }
  return `${REPOSITORY}/tree/main/${named}`;
}
