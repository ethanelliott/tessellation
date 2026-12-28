import { loadTypeScript, type TypeScript } from './load-typescript.js';
import { Source } from './source.js';
import { sourceFiles, type Tree } from './tree.js';

export type Migration = (tree: Tree) => void;

export function codemod(
  module: string,
  change: (source: Source) => void,
): Migration {
  return (tree) => {
    let compiler: TypeScript | undefined;
    for (const path of sourceFiles(tree)) {
      const text = tree.read(path, 'utf8');
      if (text?.includes(module) !== true) {
        continue;
      }
      compiler ??= loadTypeScript(tree.root);
      const source = new Source(compiler, path, text);
      change(source);
      const changed = source.result();
      if (changed !== text) {
        tree.write(path, changed);
      }
    }
  };
}
