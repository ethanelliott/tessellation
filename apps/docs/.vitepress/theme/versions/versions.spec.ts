import { describe, expect, it } from 'vitest';

import { pagePath, versionsAt } from './versions.ts';

const VERSIONS = {
  latest: 'https://example.com/docs/',
  next: 'https://example.com/docs/next/',
};

describe('versionsAt', () => {
  it('finds the next version from the latest', () => {
    expect(versionsAt(VERSIONS.latest, true)).toEqual(VERSIONS);
  });

  it('finds the latest version from the next', () => {
    expect(versionsAt(VERSIONS.next, false)).toEqual(VERSIONS);
  });
});

describe('pagePath', () => {
  it.each([
    ['index.md', ''],
    ['cookbook.md', 'cookbook'],
    ['core/index.md', 'core/'],
    ['core/lifecycle.md', 'core/lifecycle'],
    ['api/core/classes/reindex.md', 'api/core/classes/reindex'],
  ])('finds where %s is served', (file, path) => {
    expect(pagePath(file)).toBe(path);
  });
});
