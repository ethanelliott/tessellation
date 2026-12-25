import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { PAGES } from './contents.mts';
import { brokenHomeLinks, guideOf } from './guide.mts';
import { writeReference } from './reference.mts';
import { type SourceFile, sourceFile } from './source-file.mts';

const app = resolve(import.meta.dirname, '..');
const root = resolve(app, '../..');
const output = join(app, 'pages');

function readSources(): Map<string, SourceFile> {
  const paths = new Set(PAGES.map(({ file }) => file));
  return new Map(
    [...paths].map((path) => [
      path,
      sourceFile(path, readFileSync(join(root, path), 'utf8')),
    ]),
  );
}

function writeGuide(): void {
  const { pages, problems: guideProblems } = guideOf(
    PAGES,
    readSources(),
    (path) => existsSync(join(root, path)),
  );
  const home = readFileSync(join(app, 'content/index.md'), 'utf8');
  const problems = [...guideProblems, ...brokenHomeLinks(home, pages)];
  if (problems.length > 0) {
    throw new Error(`The guide has problems:\n- ${problems.join('\n- ')}`);
  }
  for (const { path, markdown } of pages) {
    const file = join(output, `${path}${path.endsWith('/') ? 'index' : ''}.md`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, markdown);
  }
}

function copyIcon(size: number, name: string): void {
  copyFileSync(
    join(root, `icons/icon-${size}x${size}.png`),
    join(output, 'public', name),
  );
}

rmSync(output, { recursive: true, force: true });
cpSync(join(app, 'content'), output, { recursive: true });
copyIcon(64, 'favicon.png');
copyIcon(192, 'logo.png');
writeGuide();
await writeReference(root, join(output, 'api'));
