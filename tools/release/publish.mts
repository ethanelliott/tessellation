import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { z } from 'zod';

const { values } = parseArgs({
  options: {
    tag: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
const tag = values.tag;
const dryRun = values['dry-run'];
if (tag === undefined || tag === '') {
  throw new Error('Pass the dist-tag to publish under: --tag latest');
}

const root = resolve(import.meta.dirname, '../..');
const NxJson = z.object({
  release: z.object({ projects: z.array(z.string()) }),
});
const Manifest = z.object({ name: z.string(), version: z.string() });

const { projects } = NxJson.parse(
  JSON.parse(readFileSync(join(root, 'nx.json'), 'utf8')),
).release;

function isPublished(name: string, version: string): boolean {
  try {
    const output = execFileSync(
      'npm',
      ['view', `${name}@${version}`, 'version', '--json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return output.trim() !== '';
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    if (stderr.includes('E404')) {
      return false;
    }
    throw error;
  }
}

function pack(directory: string, destination: string): string {
  const before = new Set(readdirSync(destination));
  execFileSync('bun', ['pm', 'pack', '--quiet', '--destination', destination], {
    cwd: directory,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const created = readdirSync(destination).filter((file) => !before.has(file));
  if (created.length !== 1) {
    throw new Error(
      `bun pm pack created ${created.length} files in ${directory}.`,
    );
  }
  return join(destination, created[0]);
}

const work = mkdtempSync(join(tmpdir(), 'tessellation-publish-'));
let failed = false;
try {
  for (const project of projects) {
    const directory = join(root, 'packages', project);
    const { name, version } = Manifest.parse(
      JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
    );

    if (!dryRun && isPublished(name, version)) {
      console.log(`Skipped ${name}@${version}: npm already has it.`);
      continue;
    }

    const tarball = pack(directory, work);
    const args = ['publish', tarball, '--tag', tag, '--access', 'public'];
    if (dryRun) {
      args.push('--dry-run');
    }
    console.log(`\n▸ npm ${args.join(' ')}`);
    try {
      execFileSync('npm', args, { stdio: 'inherit' });
    } catch (error) {
      console.error(`✗ Publishing ${name}@${version} failed.`, error);
      failed = true;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failed) {
  process.exit(1);
}
