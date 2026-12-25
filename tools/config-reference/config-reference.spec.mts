import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { REFERENCE_FILE, renderConfigReference } from './config-reference.mts';

describe('the config reference', () => {
  it('matches the config sections', { timeout: 60_000 }, () => {
    expect(
      readFileSync(REFERENCE_FILE, 'utf8'),
      'Run node tools/config-reference/config-reference.mts to update docs/config-reference.md.',
    ).toBe(renderConfigReference());
  });
});
