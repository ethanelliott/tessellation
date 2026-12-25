import { describe, expect, it } from 'vitest';

import { planRelease } from './plan-release.mts';

const STABLE = ['v2.3.0', 'v2.4.0'];
const CANDIDATE = [...STABLE, 'v3.0.0-rc.0'];

describe('planRelease', () => {
  it('counts a stable bump from the last stable release', () => {
    expect(planRelease('patch', STABLE)).toEqual({ version: '2.4.1' });
    expect(planRelease('minor', STABLE)).toEqual({ version: '2.5.0' });
    expect(planRelease('major', STABLE)).toEqual({ version: '3.0.0' });
    expect(planRelease('minor', [])).toEqual({ version: '0.1.0' });
  });

  it('starts a prerelease once, then increments it', () => {
    expect(planRelease('premajor', STABLE, 'rc')).toEqual({
      version: '3.0.0-rc.0',
    });
    expect(planRelease('premajor', CANDIDATE, 'rc')).toEqual({
      version: '3.0.0-rc.1',
    });
    expect(
      planRelease('premajor', [...CANDIDATE, 'v3.0.0-rc.9', 'v3.0.0-rc.10']),
    ).toEqual({ version: '3.0.0-rc.11' });
  });

  it('keeps the identifier in use, and starts with beta', () => {
    expect(planRelease('preminor', STABLE)).toEqual({
      version: '2.5.0-beta.0',
    });
    expect(planRelease('premajor', CANDIDATE)).toEqual({
      version: '3.0.0-rc.1',
    });
  });

  it('moves a prerelease to a later identifier or a larger bump', () => {
    const beta = [...STABLE, 'v2.5.0-beta.3'];

    expect(planRelease('preminor', beta, 'rc')).toEqual({
      version: '2.5.0-rc.0',
    });
    expect(planRelease('premajor', beta)).toEqual({ version: '3.0.0-beta.0' });
  });

  it('finishes a prerelease with its stable version', () => {
    expect(planRelease('major', CANDIDATE)).toEqual({ version: '3.0.0' });
    expect(planRelease('premajor', [...CANDIDATE, 'v3.0.0'])).toEqual({
      version: '4.0.0-beta.0',
    });
  });

  it('leaves auto to the commits, within the prerelease in progress', () => {
    expect(planRelease('auto', STABLE)).toEqual({});
    expect(planRelease('auto', CANDIDATE)).toEqual({ preid: 'rc' });
    expect(planRelease('auto', [...CANDIDATE, 'v3.0.0'])).toEqual({});
  });

  it('refuses a version older than the last release', () => {
    expect(() => planRelease('minor', CANDIDATE)).toThrow(
      'minor would release 2.5.0, which is older than 3.0.0-rc.0.',
    );
    expect(() => planRelease('premajor', CANDIDATE, 'beta')).toThrow(
      'premajor would release 3.0.0-beta.0, which is older than 3.0.0-rc.0.',
    );
  });
});
