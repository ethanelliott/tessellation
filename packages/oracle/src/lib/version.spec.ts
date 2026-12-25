import { describe, expect, it } from 'vitest';

import { checkVersion } from './version.js';

describe('checkVersion()', () => {
  it('refuses databases before 23ai', () => {
    expect(() => {
      checkVersion('19.25.0.0.0');
    }).toThrow('needs Oracle Database 23ai or later, not 19.25.0.0.0');
    expect(() => {
      checkVersion('23.4.0.24.5');
    }).not.toThrow();
  });
});
