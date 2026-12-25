import { gt, inc, prerelease, rsort, valid } from 'semver';

export const BUMPS = [
  'auto',
  'patch',
  'minor',
  'major',
  'prepatch',
  'preminor',
  'premajor',
] as const;

type Bump = (typeof BUMPS)[number];

export interface ReleasePlan {
  readonly version?: string;
  readonly preid?: string;
}

const UNRELEASED = '0.0.0';
const FIRST_PREID = 'beta';

const STABLE_BUMPS = {
  patch: 'patch',
  minor: 'minor',
  major: 'major',
  prepatch: 'patch',
  preminor: 'minor',
  premajor: 'major',
} as const;

function identifier(version: string): string | undefined {
  const first = prerelease(version)?.[0];
  return first === undefined ? undefined : String(first);
}

function increment(
  version: string,
  bump: 'patch' | 'minor' | 'major' | 'prerelease',
): string {
  const next = inc(version, bump);
  if (next === null) {
    throw new Error(`${version} is not a version.`);
  }
  return next;
}

export function planRelease(
  bump: Bump,
  tags: readonly string[],
  preid?: string,
): ReleasePlan {
  const released = rsort(
    tags.map((tag) => valid(tag)).filter((version) => version !== null),
  );
  const latest = released[0] ?? UNRELEASED;
  const current = identifier(latest);
  if (bump === 'auto') {
    return current === undefined ? {} : { preid: current };
  }

  const stable =
    released.find((version) => identifier(version) === undefined) ?? UNRELEASED;
  const target = increment(stable, STABLE_BUMPS[bump]);
  let version = target;
  if (bump.startsWith('pre')) {
    const series = `${target}-${preid ?? current ?? FIRST_PREID}.`;
    const previous = released.find((candidate) => candidate.startsWith(series));
    version =
      previous === undefined ? `${series}0` : increment(previous, 'prerelease');
  }
  if (!gt(version, latest)) {
    throw new Error(
      `${bump} would release ${version}, which is older than ${latest}. Pick auto to continue ${latest}, or a larger bump.`,
    );
  }
  return { version };
}
