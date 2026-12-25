import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { bundle, entryPoints } from './bundle.mts';

const directory = process.cwd();
const manifest: unknown = JSON.parse(
  readFileSync(join(directory, 'package.json'), 'utf8'),
);

rmSync(join(directory, 'dist'), { recursive: true, force: true });
execFileSync('tsc', ['--build', 'tsconfig.lib.json'], { stdio: 'inherit' });
bundle(directory, entryPoints(manifest));
