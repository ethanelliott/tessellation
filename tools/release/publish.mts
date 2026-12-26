import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { z } from 'zod';

import { type Publishable, publishWaves } from './publish-order.mts';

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

const flags = ['--tag', tag, '--access', 'public'];
if (dryRun) {
  flags.push('--dry-run');
}

const root = resolve(import.meta.dirname, '../..');
const NxJson = z.object({
  release: z.object({ projects: z.array(z.string()) }),
});
const { projects } = NxJson.parse(
  JSON.parse(readFileSync(join(root, 'nx.json'), 'utf8')),
).release;

const Dependencies = z.record(z.string(), z.string()).default({});
const Manifest = z.object({
  name: z.string(),
  version: z.string(),
  dependencies: Dependencies,
  optionalDependencies: Dependencies,
  peerDependencies: Dependencies,
});

interface Package extends Publishable {
  readonly version: string;
  readonly directory: string;
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const run = promisify(execFile);

function readPackage(project: string): Package {
  const directory = join(root, 'packages', project);
  const manifest = Manifest.parse(
    JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
  );
  return {
    name: manifest.name,
    version: manifest.version,
    directory,
    needs: Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    }),
  };
}

function stderrOf(error: unknown): string {
  return error instanceof Error && 'stderr' in error
    ? String(error.stderr)
    : '';
}

async function isPublished({ name, version }: Package): Promise<boolean> {
  try {
    const { stdout } = await run('npm', [
      'view',
      `${name}@${version}`,
      'version',
      '--json',
    ]);
    return stdout.trim() !== '';
  } catch (error) {
    if (stderrOf(error).includes('E404')) {
      return false;
    }
    throw error;
  }
}

async function pack({ name, directory }: Package): Promise<string> {
  const destination = mkdtempSync(join(work, 'package-'));
  await run('bun', ['pm', 'pack', '--quiet', '--destination', destination], {
    cwd: directory,
  });
  const created = readdirSync(destination);
  if (created.length !== 1) {
    throw new Error(`bun pm pack created ${created.length} files for ${name}.`);
  }
  return join(destination, created[0]);
}

async function publish(target: Package): Promise<void> {
  const label = `${target.name}@${target.version}`;
  if (await isPublished(target)) {
    console.log(`Skipped ${label}: npm already has it.`);
    return;
  }
  const tarball = await pack(target);
  const { stdout, stderr } = await run('npm', ['publish', tarball, ...flags], {
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  console.log(`\n▸ ${label}\n${stderr}${stdout}`);
}

async function publishAll(wave: readonly Package[]): Promise<boolean> {
  const results = await Promise.allSettled(wave.map(publish));
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      const { name, version } = wave[index];
      console.error(`✗ Publishing ${name}@${version} failed.`, result.reason);
    }
  }
  return results.every(({ status }) => status === 'fulfilled');
}

const work = mkdtempSync(join(tmpdir(), 'tessellation-publish-'));
try {
  for (const wave of publishWaves(projects.map(readPackage))) {
    if (!(await publishAll(wave))) {
      console.error(
        'Stopped before the packages that depend on these. Run the release again with auto to publish the rest.',
      );
      process.exitCode = 1;
      break;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
