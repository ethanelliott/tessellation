const SOURCE = /\.[cm]?tsx?$/;
const DECLARATIONS = /\.d\.[cm]?ts$/;
const SKIPPED_DIRECTORIES = new Set(['dist', 'node_modules']);

export interface Tree {
  readonly root: string;
  readonly children: (directory: string) => string[];
  readonly isFile: (path: string) => boolean;
  readonly read: (path: string, encoding: 'utf8') => string | null;
  readonly write: (path: string, content: string) => void;
}

function isSearched(name: string): boolean {
  return !name.startsWith('.') && !SKIPPED_DIRECTORIES.has(name);
}

function isSource(name: string): boolean {
  return SOURCE.test(name) && !DECLARATIONS.test(name);
}

function filesWhere(
  tree: Tree,
  matches: (name: string) => boolean,
  directory = '',
): string[] {
  return tree.children(directory).flatMap((name) => {
    const path = directory === '' ? name : `${directory}/${name}`;
    if (tree.isFile(path)) {
      return matches(name) ? [path] : [];
    }
    return isSearched(name) ? filesWhere(tree, matches, path) : [];
  });
}

export function sourceFiles(tree: Tree): string[] {
  return filesWhere(tree, isSource);
}

export function filesNamed(tree: Tree, wanted: string): string[] {
  return filesWhere(tree, (name) => name === wanted);
}
