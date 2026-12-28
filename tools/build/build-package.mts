import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { bundle, entryPoints, migrationsFile } from './bundle.mts';

const directory = process.cwd();

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(directory, file), 'utf8'));
}

const manifest = readJson('package.json');
const migrations = migrationsFile(manifest);

rmSync(join(directory, 'dist'), { recursive: true, force: true });
execFileSync('tsc', ['--build', 'tsconfig.lib.json'], { stdio: 'inherit' });
bundle(
  directory,
  entryPoints(
    manifest,
    migrations === undefined ? undefined : readJson(migrations),
  ),
);
