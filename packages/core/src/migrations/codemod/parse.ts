import type ts from 'typescript';

import type { TypeScript } from './load-typescript.js';

export interface ParsedFile {
  readonly file: ts.SourceFile;
  readonly checker: ts.TypeChecker;
}

export function parse(
  compiler: TypeScript,
  path: string,
  text: string,
): ParsedFile {
  const file = compiler.createSourceFile(
    path,
    text,
    compiler.ScriptTarget.Latest,
    true,
  );
  const program = compiler.createProgram({
    rootNames: [path],
    options: { noLib: true, noResolve: true, types: [] },
    host: {
      getSourceFile: (name) => (name === path ? file : undefined),
      getDefaultLibFileName: () => 'lib.d.ts',
      getCurrentDirectory: () => '',
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n',
      useCaseSensitiveFileNames: () => true,
      fileExists: (name) => name === path,
      readFile: () => undefined,
      writeFile: () => undefined,
    },
  });
  return { file, checker: program.getTypeChecker() };
}
