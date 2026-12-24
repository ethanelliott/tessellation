import { describe, expect, it } from 'vitest';

import { currentLogFields } from '../logging/log-context.js';
import {
  acrossTenants,
  currentTenant,
  tenantScope,
  withTenant,
} from './tenancy.js';

describe('withTenant()', () => {
  it('says who the running code is for, and adds it to the logs', async () => {
    const seen = await withTenant('acme', async () => {
      await Promise.resolve();
      return [currentTenant(), tenantScope(), currentLogFields()];
    });
    expect(seen).toEqual(['acme', 'acme', { tenant: 'acme' }]);
  });

  it('gives no tenant across all of them, and throws without one', () => {
    withTenant('acme', () => {
      acrossTenants(() => {
        expect(tenantScope()).toBeUndefined();
        expect(() => currentTenant()).toThrow('no tenant in particular');
      });
    });
    expect(() => tenantScope()).toThrow('withTenant()');
  });
});
