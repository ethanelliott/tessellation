import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

import { type Manifest, readManifest } from './manifest.js';

const SCOPE = '@tessellation/';
const CORE = `${SCOPE}core`;

interface Installed {
  readonly name: string;
  readonly version: string;
  readonly manifest: string;
}

interface Packages {
  readonly installed: readonly Installed[];
  readonly absent: readonly string[];
}

export function tessellationPackages(
  project: string,
  { dependencies, devDependencies }: Manifest,
): Packages {
  const names = Object.keys({ ...dependencies, ...devDependencies }).filter(
    (name) => name.startsWith(SCOPE),
  );
  const installed: Installed[] = [];
  const absent: string[] = [];
  for (const name of names) {
    const manifest = locate(name, project);
    if (manifest === undefined) {
      absent.push(name);
    } else {
      const { version = '' } = readManifest(manifest);
      installed.push({ name, version, manifest });
    }
  }
  return { installed, absent };
}

export function coreCopies({ installed }: Packages): string[] {
  const copies = installed.map(({ name, manifest }) =>
    name === CORE ? manifest : locate(CORE, manifest),
  );
  return [...new Set(copies.filter((copy) => copy !== undefined))];
}

function locate(name: string, from: string): string | undefined {
  try {
    return realpathSync(createRequire(from).resolve(`${name}/package.json`));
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
