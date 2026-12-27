import { describe, expect, it } from 'vitest';

import { testedCommit, verdictOf } from './ci-verdict.mts';

const url = 'https://github.com/runs/1';

function run(
  status: string,
  conclusion: string | null = null,
): Parameters<typeof verdictOf>[0][number] {
  return { status, conclusion, html_url: url };
}

describe('verdictOf', () => {
  it('passes only a run that ended in success', () => {
    expect(verdictOf([run('completed', 'success')])).toEqual({
      state: 'passed',
      url,
    });
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped']) {
      expect(verdictOf([run('completed', conclusion)]).state).toBe('failed');
    }
  });

  it('waits for a run that has not ended, whatever an older one says', () => {
    for (const status of ['queued', 'in_progress', 'waiting']) {
      expect(verdictOf([run(status), run('completed', 'success')]).state).toBe(
        'running',
      );
    }
  });

  it('knows when there is no run', () => {
    expect(verdictOf([])).toEqual({ state: 'missing' });
  });
});

describe('testedCommit', () => {
  it('is the newest commit, or the one its release was made from', () => {
    const older = { sha: 'b', isRelease: false };

    expect(testedCommit([{ sha: 'a', isRelease: false }, older])).toBe('a');
    expect(testedCommit([{ sha: 'a', isRelease: true }, older])).toBe('b');
  });

  it('refuses when there is none', () => {
    expect(() => testedCommit([{ sha: 'a', isRelease: true }])).toThrow(
      'CI has run on none',
    );
  });
});
