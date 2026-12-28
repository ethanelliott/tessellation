import { createRequire } from 'node:module';
import { join } from 'node:path';

import type ts from 'typescript';

export type TypeScript = typeof ts;

const PACKAGES = ['typescript', '@typescript/typescript6'];

function hasCompilerApi(loaded: unknown): loaded is TypeScript {
  return (
    typeof loaded === 'object' &&
    loaded !== null &&
    'createProgram' in loaded &&
    typeof loaded.createProgram === 'function'
  );
}

function load(require: NodeJS.Require, name: string): unknown {
  try {
    return require(name);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'MODULE_NOT_FOUND'
    ) {
      return undefined;
    }
    throw error;
  }
}

export function loadTypeScript(root: string): TypeScript {
  const require = createRequire(join(root, 'package.json'));
  for (const name of PACKAGES) {
    const loaded = load(require, name);
    if (hasCompilerApi(loaded)) {
      return loaded;
    }
  }
  throw new Error(
    'The migrations of Tessellation read your code with the compiler API of TypeScript, which TypeScript 7 does not have. Install typescript 5.8 to 6, or @typescript/typescript6 beside a later one, in the root of the workspace. Then run the migrations again.',
  );
}
