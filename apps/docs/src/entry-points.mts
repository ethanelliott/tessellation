import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

const SCOPE = '@tessellation/';

const Manifest = z.object({
  name: z.string().startsWith(SCOPE),
  exports: z.record(
    z.string(),
    z.union([z.string(), z.object({ '@tessellation/source': z.string() })]),
  ),
});

export interface EntryPoint {
  readonly name: string;
  readonly path: string;
  readonly file: string;
}

export function entryPoints(root: string): EntryPoint[] {
  const packages = join(root, 'packages');
  return readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => join(packages, name))
    .flatMap(entryPointsOf);
}

function entryPointsOf(directory: string): EntryPoint[] {
  const manifest = Manifest.parse(
    JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
  );
  return Object.entries(manifest.exports).flatMap(([key, target]) => {
    if (typeof target === 'string') {
      return [];
    }
    const name = `${manifest.name}${key.slice(1)}`;
    return [
      {
        name,
        path: name.slice(SCOPE.length),
        file: join(directory, target['@tessellation/source']),
      },
    ];
  });
}
