import { describe, expect, it } from 'vitest';

import type { PageSource } from './contents.mts';
import { brokenHomeLinks, type Guide, guideOf } from './guide.mts';
import { sourceFile } from './source-file.mts';

const README = `# @acme/web

A web server. See [routes](#routes) and [options](#options-1).

## Routes

A route has [options](#options).

### Options

\`\`\`md
## Not a heading, nor a [link](missing.md)
\`\`\`

## Files

Files have [options](#options-1), as in [the guide](../../docs/guide.md#start).

### Options

See [the example](../../apps/example) or [elsewhere](https://example.com/a.md).
`;

const CONTENTS: PageSource[] = [
  page('web/', 'packages/web/README.md', ['']),
  page('web/routes', 'packages/web/README.md', ['Routes']),
  page('web/files', 'packages/web/README.md', ['Files']),
  page('guide', 'docs/guide.md'),
];

function page(path: string, file: string, sections?: string[]): PageSource {
  return { path, file, sections, title: sections?.[0] ?? 'Guide' };
}

function build(contents = CONTENTS, readme = README): Guide {
  const files = [
    sourceFile('packages/web/README.md', readme),
    sourceFile(
      'docs/guide.md',
      '# Guide\n\n## Start\n\nUse [web](../packages/web).',
    ),
  ];
  return guideOf(
    contents,
    new Map(files.map((file) => [file.path, file])),
    (path) => path === 'apps/example',
  );
}

function markdownOf(guide: Guide, path: string): string {
  return (
    guide.pages.find((candidate) => candidate.path === path)?.markdown ?? ''
  );
}

describe('guideOf', () => {
  it('makes a page of a section, with its headings a level up', () => {
    const routes = markdownOf(build(), 'web/routes');

    expect(routes).toContain('# Routes\n');
    expect(routes).toContain('\n## Options');
    expect(routes).not.toContain('Files have');
  });

  it('points links at the page and heading that their target moved to', () => {
    const guide = build();

    expect(guide.problems).toEqual([]);
    expect(markdownOf(guide, 'web/')).toContain(
      '[routes](/web/routes) and [options](/web/files#options)',
    );
    expect(markdownOf(guide, 'web/routes')).toContain('[options](#options)');
    expect(markdownOf(guide, 'web/files')).toContain('(/guide#start)');
    expect(markdownOf(guide, 'guide')).toContain('[web](/web/)');
  });

  it('links to GitHub for what is not on the site', () => {
    const files = markdownOf(build(), 'web/files');

    expect(files).toContain('/tessellation/tree/main/apps/example)');
    expect(files).toContain('(https://example.com/a.md)');
  });

  it('leaves code as it is', () => {
    expect(markdownOf(build(), 'web/routes')).toContain(
      '## Not a heading, nor a [link](missing.md)',
    );
  });

  it('describes a page by its first paragraph', () => {
    expect(markdownOf(build(), 'web/')).toContain(
      'description: "A web server. See routes and options."',
    );
  });

  it('reports sections that are on no page, or on two', () => {
    const [intro, routes, , guide] = CONTENTS;

    expect(build([intro, routes, routes, guide]).problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('the section "Files" is on no page'),
        expect.stringContaining('"Routes" is on more than one page'),
      ]),
    );
  });

  it('reports a page made from a section that is gone', () => {
    const readme = README.replace('## Files', '## Assets');

    expect(build(CONTENTS, readme).problems).toContainEqual(
      expect.stringContaining('has no section "Files"'),
    );
  });

  it.each(['#nowhere', 'missing.md', '../../docs/guide.md#nowhere'])(
    'reports the broken link %s',
    (target) => {
      const readme = `${README}\n[broken](${target})`;

      expect(build(CONTENTS, readme).problems).toEqual([
        `packages/web/README.md links to ${target}, which does not exist.`,
      ]);
    },
  );
});

describe('brokenHomeLinks', () => {
  it('finds links to pages and headings that do not exist', () => {
    const home =
      '<a href="./guide#start"> <a href="./web/"> <a href="./guide#end">';

    expect(brokenHomeLinks(home, build().pages)).toEqual([
      'The home page links to guide#end, which does not exist.',
    ]);
  });
});
