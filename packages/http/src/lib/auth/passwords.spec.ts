import { argon2Sync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { hashPassword, needsRehash, verifyPassword } from '../../index.js';

function stored(memory: number, passes: number): string {
  const nonce = Buffer.from('0123456789abcdef');
  const hash = argon2Sync('argon2id', {
    message: 'secret',
    nonce,
    memory,
    passes,
    parallelism: 1,
    tagLength: 32,
  });
  const encoded = [nonce, hash]
    .map((bytes) => bytes.toString('base64').replaceAll('=', ''))
    .join('$');
  return `$argon2id$v=19$m=${memory},t=${passes},p=1$${encoded}`;
}

describe('passwords', () => {
  it('hashes with a salt, and verifies', async () => {
    const [first, second] = await Promise.all([
      hashPassword('correct horse'),
      hashPassword('correct horse'),
    ]);

    expect(first).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[\w+/]{22}\$[\w+/]{43}$/,
    );
    expect(second).not.toBe(first);
    expect(await verifyPassword('correct horse', first)).toBe(true);
    expect(await verifyPassword('correct horse ', first)).toBe(false);
    expect(needsRehash(first)).toBe(false);
  });

  it('takes the same password typed on another keyboard', async () => {
    const hash = await hashPassword('caf\u00e9');
    expect(await verifyPassword('cafe\u0301', hash)).toBe(true);
  });

  it('verifies hashes of another cost, and says to renew cheaper ones', async () => {
    const cheap = stored(8192, 1);
    expect(await verifyPassword('secret', cheap)).toBe(true);
    expect(needsRehash(cheap)).toBe(true);
    expect(needsRehash(stored(32_768, 3))).toBe(false);
  });

  it('refuses a missing user, and a hash it did not make', async () => {
    expect(await verifyPassword('secret', undefined)).toBe(false);
    await expect(verifyPassword('secret', '$2b$10$abc')).rejects.toThrow(
      'not made by hashPassword()',
    );
  });
});
