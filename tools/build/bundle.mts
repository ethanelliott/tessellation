import { execFileSync } from 'node:child_process';

import { z } from 'zod';

const SOURCE = '@tessellation/source';

const Manifest = z.object({
  exports: z.record(
    z.string(),
    z.union([z.string(), z.object({ [SOURCE]: z.string() })]),
  ),
  bin: z.record(z.string(), z.string()).default({}),
});

function sourceOfBin(output: string): string {
  return output.replace('./dist/', './src/').replace(/\.js$/, '.ts');
}

export function entryPoints(manifest: unknown): string[] {
  const { exports, bin } = Manifest.parse(manifest);
  const modules = Object.values(exports).flatMap((target) =>
    typeof target === 'string' ? [] : [target[SOURCE]],
  );
  return [...modules, ...Object.values(bin).map(sourceOfBin)];
}

export function bundle(directory: string, entries: string[]): void {
  execFileSync(
    'bun',
    [
      'build',
      ...entries,
      '--outdir=dist',
      '--root=src',
      '--target=node',
      '--packages=external',
      '--splitting',
      '--chunk-naming=chunks/[name]-[hash].[ext]',
      '--keep-names',
      '--sourcemap=linked',
      '--define=process.env.NODE_ENV=process.env.NODE_ENV',
    ],
    { cwd: directory, stdio: ['ignore', 'ignore', 'inherit'] },
  );
}
