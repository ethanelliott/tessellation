/**
 * Publishes the release projects in nx.json to npm, in the release workflow
 * after `nx release` has versioned and tagged them.
 *
 * Each package is packed with `bun pm pack`, which rewrites `workspace:*` to
 * the version (the same tarballs `bun nx check-packages` checks), and the
 * tarball is published with `npm publish`. bun cannot publish here itself: it
 * has no npm trusted publishing (OIDC) and no provenance, which npm does from
 * the job's OIDC token. `nx release publish` is not used because, under bun,
 * it falls back to `npm publish` on the package directory, which would ship
 * the `workspace:*` ranges as they are.
 *
 * A version npm already has is skipped, so running it again retries a failed
 * publish.
 *
 * Usage: node tools/release/publish.mts --tag <dist-tag> [--dry-run]
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    tag: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
const tag = values.tag;
const dryRun = values['dry-run'];
if (!tag) {
  throw new Error('Pass the dist-tag to publish under: --tag latest');
}

const root = resolve(import.meta.dirname, '../..');
const nxJson = JSON.parse(readFileSync(join(root, 'nx.json'), 'utf8'));
const projects: string[] = nxJson.release.projects;

/** Whether npm already has this version. An unknown package is a no. */
function isPublished(name: string, version: string): boolean {
  try {
    const output = execFileSync(
      'npm',
      ['view', `${name}@${version}`, 'version', '--json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    // A known package without this version prints nothing.
    return output.trim() !== '';
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '');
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
    const { name, version } = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8'),
    );

    // As `nx release publish` did, a dry run shows what would be published
    // without asking the registry first.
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
      // publishConfig.provenance in the manifest turns on provenance.
      execFileSync('npm', args, { stdio: 'inherit' });
    } catch {
      console.error(`✗ Publishing ${name}@${version} failed.`);
      failed = true;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failed) {
  process.exit(1);
}
