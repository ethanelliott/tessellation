import { describe, expect, it } from 'vitest';

import { unlessRejected } from './rejected-value.js';

describe('unlessRejected()', () => {
  it('answers for values PostgreSQL refuses, and for no other error', async () => {
    const refused = Object.assign(new Error('out of range'), { code: '22003' });
    const other = Object.assign(new Error('no such table'), { code: '42P01' });
    const none = (): string => 'none';
    expect(await unlessRejected(Promise.resolve('row'), none)).toBe('row');
    expect(await unlessRejected(Promise.reject(refused), none)).toBe('none');
    await expect(unlessRejected(Promise.reject(other), none)).rejects.toBe(
      other,
    );
  });
});
