import { readFileSync } from 'node:fs';

type Entries = Readonly<Record<string, string>>;

export interface Manifest {
  readonly version?: string;
  readonly scripts?: Entries;
  readonly dependencies?: Entries;
  readonly devDependencies?: Entries;
}

export function readManifest(path: string): Manifest {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- package managers refuse a package.json of another shape.
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}
