import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { Finding } from './finding.js';
import { coreCopies, tessellationPackages } from './installed.js';
import { readManifest } from './manifest.js';

const NODE_MAJOR = 26;
const HARMLESS_ENV = /\.(?:example|sample|template|dist)$/;

export function examineProject(cwd: string): Finding[] {
  const path = join(cwd, 'package.json');
  if (!existsSync(path)) {
    return [
      {
        level: 'problem',
        message: `There is no package.json in ${cwd}.`,
        fix: 'Run tessellation doctor in the directory of the application.',
      },
    ];
  }
  const manifest = readManifest(path);
  return [
    ...nodeFindings(process.versions.node),
    ...packageFindings(tessellationPackages(path, manifest)),
    ...envFindings(cwd),
    ...startFindings(manifest.scripts?.['start']),
  ];
}

export function nodeFindings(version: string): Finding[] {
  return Number.parseInt(version, 10) >= NODE_MAJOR
    ? []
    : [
        {
          level: 'problem',
          message: `This is Node.js ${version}, and Tessellation needs ${NODE_MAJOR} or later.`,
        },
      ];
}

function packageFindings(
  packages: ReturnType<typeof tessellationPackages>,
): Finding[] {
  const { installed, absent } = packages;
  const findings: Finding[] = [];
  if (absent.length > 0) {
    findings.push({
      level: 'problem',
      message: `Not installed: ${absent.join(', ')}.`,
      fix: 'Install the dependencies.',
    });
  }
  if (new Set(installed.map(({ version }) => version)).size > 1) {
    const versions = installed.map(({ name, version }) => `${name} ${version}`);
    findings.push({
      level: 'problem',
      message: `The Tessellation packages have different versions: ${versions.join(', ')}.`,
      fix: 'They are released together. Install the same version of each.',
    });
  }
  const copies = coreCopies(packages);
  if (copies.length > 1) {
    findings.push({
      level: 'problem',
      message: `There are ${copies.length} copies of @tessellation/core, and what one provides cannot be injected with another: ${copies.join(', ')}.`,
      fix: "Install one version of it, and look at your package manager's list of duplicates.",
    });
  }
  return findings;
}

function envFindings(cwd: string): Finding[] {
  const tracked = git(cwd, 'ls-files', '--', '.env', '.env.*')
    .stdout.split('\n')
    .filter((file) => file !== '' && !HARMLESS_ENV.test(file));
  if (tracked.length > 0) {
    return [
      {
        level: 'problem',
        message: `Anyone with the repository can read ${tracked.join(', ')}.`,
        fix: `Run git rm --cached ${tracked.join(' ')}, add it to .gitignore, and replace the secrets in it.`,
      },
    ];
  }
  const exposed =
    existsSync(join(cwd, '.env')) &&
    git(cwd, 'check-ignore', '--quiet', '.env').status === 1;
  return exposed
    ? [
        {
          level: 'advice',
          message: 'Git does not ignore .env, so it is easily committed.',
          fix: 'Add .env to .gitignore.',
        },
      ]
    : [];
}

function startFindings(start: string | undefined): Finding[] {
  return start?.startsWith('node ') === true &&
    !start.includes('--enable-source-maps')
    ? [
        {
          level: 'advice',
          message:
            'Stack traces show the bundled files of packages, not their source.',
          fix: 'Add --enable-source-maps to node in the start script, and wherever production starts the application.',
        },
      ]
    : [];
}

function git(
  cwd: string,
  ...args: string[]
): { readonly status: number | null; readonly stdout: string } {
  const { status, stdout } = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- null when git is not installed.
  return { status, stdout: stdout ?? '' };
}
