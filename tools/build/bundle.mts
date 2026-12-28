import { execFileSync } from 'node:child_process';

import { z } from 'zod';

const SOURCE = '@tessellation/source';

const Manifest = z.object({
  exports: z.record(
    z.string(),
    z.union([z.string(), z.object({ [SOURCE]: z.string() })]),
  ),
  bin: z.record(z.string(), z.string()).default({}),
  'nx-migrations': z.object({ migrations: z.string().optional() }).optional(),
});

const Migrations = z.object({
  generators: z.record(z.string(), z.object({ implementation: z.string() })),
});

function sourceOf(output: string): string {
  return output.replace('./dist/', './src/').replace(/\.js$/, '.ts');
}

export function migrationsFile(manifest: unknown): string | undefined {
  return Manifest.parse(manifest)['nx-migrations']?.migrations;
}

export function implementations(migrations: unknown): string[] {
  const { generators } = Migrations.parse(migrations);
  return Object.values(generators).map(
    ({ implementation }) => implementation.split('#')[0],
  );
}

export function entryPoints(manifest: unknown, migrations?: unknown): string[] {
  const { exports, bin } = Manifest.parse(manifest);
  const modules = Object.values(exports).flatMap((target) =>
    typeof target === 'string' ? [] : [target[SOURCE]],
  );
  const outputs = [
    ...Object.values(bin),
    ...(migrations === undefined ? [] : implementations(migrations)),
  ];
  return [...new Set([...modules, ...outputs.map(sourceOf)])];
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
