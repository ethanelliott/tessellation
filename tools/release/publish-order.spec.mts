import { describe, expect, it } from 'vitest';

import { publishWaves } from './publish-order.mts';

const core = { name: 'core', needs: [] };
const orm = { name: 'orm', needs: ['zod'] };
const http = { name: 'http', needs: ['core'] };
const admin = { name: 'admin', needs: ['core', 'http', 'orm'] };

describe('publishWaves', () => {
  it('publishes a package after all it needs, and the rest together', () => {
    expect(publishWaves([admin, http, orm, core])).toEqual([
      [orm, core],
      [http],
      [admin],
    ]);
  });

  it('refuses packages that need each other', () => {
    expect(() =>
      publishWaves([
        core,
        { name: 'a', needs: ['b'] },
        { name: 'b', needs: ['a'] },
      ]),
    ).toThrow('depend on each other: a, b.');
  });
});
