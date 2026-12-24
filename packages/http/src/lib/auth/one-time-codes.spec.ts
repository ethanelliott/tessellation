import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRecoveryCodes,
  createTotpSecret,
  matchRecoveryCode,
  totpUri,
  verifyTotp,
} from '../../index.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function at(seconds: number): void {
  vi.useFakeTimers({ toFake: ['Date'], now: seconds * 1000 });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('one-time codes', () => {
  it.each([
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ])('checks the code RFC 6238 gives for %i', (seconds, code) => {
    at(seconds);
    const step = Math.floor(seconds / 30);
    expect(verifyTotp(code, RFC_SECRET)).toBe(step);
    expect(verifyTotp(`${code.slice(0, 3)} ${code.slice(3)}`, RFC_SECRET)).toBe(
      step,
    );
    expect(verifyTotp('000000', RFC_SECRET)).toBeUndefined();
    expect(verifyTotp('', RFC_SECRET)).toBeUndefined();
  });

  it('allows for clocks that are off, and takes each code once', () => {
    at(59 + 30);
    expect(verifyTotp('287082', RFC_SECRET)).toBe(1);
    expect(verifyTotp('287082', RFC_SECRET, { window: 0 })).toBeUndefined();
    expect(verifyTotp('287082', RFC_SECRET, { after: null })).toBe(1);
    expect(verifyTotp('287082', RFC_SECRET, { after: 0 })).toBe(1);
    expect(verifyTotp('287082', RFC_SECRET, { after: 1 })).toBeUndefined();
    at(59 + 60);
    expect(verifyTotp('287082', RFC_SECRET)).toBeUndefined();
  });

  it('makes secrets, and links for authenticator apps', () => {
    const secret = createTotpSecret();
    expect(secret).toMatch(/^[2-7A-Z]{32}$/);
    expect(createTotpSecret()).not.toBe(secret);
    expect(totpUri(secret, { issuer: 'Bake & Co', account: 'ada@x.dev' })).toBe(
      `otpauth://totp/Bake%20%26%20Co:ada%40x.dev?secret=${secret}&issuer=Bake%20%26%20Co`,
    );
    expect(() => totpUri(secret, { issuer: 'a:b', account: 'c' })).toThrow(
      'without a colon',
    );
    expect(() => verifyTotp('123456', 'not base32!')).toThrow('as base32');
    expect(() => verifyTotp('123456', secret, { window: 99 })).toThrow(
      'window of 0 to 10',
    );
  });

  it('makes recovery codes, and finds the hash of the one given', () => {
    const { codes, hashes } = createRecoveryCodes(3);
    expect(codes).toHaveLength(3);
    expect(codes[0]).toMatch(/^([2-7A-Z]{4}-){3}[2-7A-Z]{4}$/);
    const typed = codes[1].toLowerCase().replaceAll('-', ' ');
    expect(matchRecoveryCode(typed, hashes)).toBe(hashes[1]);
    expect(matchRecoveryCode('AAAA-AAAA-AAAA-AAAA', hashes)).toBeUndefined();
  });
});
