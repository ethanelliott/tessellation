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

export function sourceFiles(tree: Tree, directory = ''): string[] {
  return tree.children(directory).flatMap((name) => {
    const path = directory === '' ? name : `${directory}/${name}`;
    if (tree.isFile(path)) {
      return isSource(name) ? [path] : [];
    }
    return isSearched(name) ? sourceFiles(tree, path) : [];
  });
}
