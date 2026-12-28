import { filesNamed, type Tree } from '../codemod/tree.js';

type Section = Record<string, unknown>;

const HTTP = '@tessellation/http';
const UWEBSOCKETS = 'uWebSockets.js';
const ADDRESS =
  'https://codeload.github.com/uNetworking/uWebSockets.js/tar.gz/c452ac24524cac8eedc6c08b3025038c6e349712';
const INSTALLED = ['dependencies', 'devDependencies', 'optionalDependencies'];
const OVERRIDES = ['overrides', 'resolutions', 'pnpm'];
const PNPM_WORKSPACE = 'pnpm-workspace.yaml';

function isSection(value: unknown): value is Section {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsed(text: string): Section | undefined {
  try {
    const manifest: unknown = JSON.parse(text);
    return isSection(manifest) ? manifest : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

function sectionsWith(manifest: Section, name: string): string[] {
  return INSTALLED.filter((key) => {
    const section = manifest[key];
    return isSection(section) && name in section;
  });
}

function overridesIt(tree: Tree, path: string): boolean {
  const text = tree.read(path, 'utf8') ?? '';
  if (path === PNPM_WORKSPACE) {
    return text.includes(UWEBSOCKETS);
  }
  const manifest = parsed(text);
  return OVERRIDES.some((key) =>
    JSON.stringify(manifest?.[key] ?? {}).includes(UWEBSOCKETS),
  );
}

function withUwebsockets(dependencies: Section): Section {
  const entries = Object.entries(dependencies);
  const next = entries.findIndex(
    ([name]) => name.localeCompare(UWEBSOCKETS, 'en') > 0,
  );
  return Object.fromEntries(
    entries.toSpliced(next === -1 ? entries.length : next, 0, [
      UWEBSOCKETS,
      ADDRESS,
    ]),
  );
}

function changed(text: string): string {
  const manifest = parsed(text);
  if (
    manifest === undefined ||
    sectionsWith(manifest, UWEBSOCKETS).length > 0
  ) {
    return text;
  }
  const section = sectionsWith(manifest, HTTP).at(0);
  if (section === undefined) {
    return text;
  }
  const dependencies = manifest[section];
  if (!isSection(dependencies)) {
    return text;
  }
  const indent = /^[\t ]+(?=")/m.exec(text)?.[0] ?? 2;
  const end = /\s*$/.exec(text)?.[0] ?? '';
  return (
    JSON.stringify(
      { ...manifest, [section]: withUwebsockets(dependencies) },
      null,
      indent,
    ) + end
  );
}

export function addUwebsockets(tree: Tree): string[] {
  const added = filesNamed(tree, 'package.json').flatMap((path) => {
    const before = tree.read(path, 'utf8') ?? '';
    const after = changed(before);
    return after === before ? [] : [{ path, after }];
  });
  if (added.length === 0) {
    return [];
  }
  const paths = added.map(({ path }) => path).join(', ');
  const override = ['package.json', PNPM_WORKSPACE].find((path) =>
    overridesIt(tree, path),
  );
  if (override !== undefined) {
    return [
      `${override} overrides uWebSockets.js, so it was not added to ${paths}. @tessellation/http no longer installs it: remove the override if it was there to leave it out, and set http.transport to node on Node.js. Otherwise add uWebSockets.js to use it.`,
    ];
  }
  for (const { path, after } of added) {
    tree.write(path, after);
  }
  return [
    `uWebSockets.js was added to ${paths}, since @tessellation/http no longer installs it. Install the dependencies again. Remove it where the server runs on Bun, or has http.tls or http.transport: node, and does not use it.`,
  ];
}
