import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { fromBase32, toBase32 } from './base32.js';

export interface VerifyTotpOptions {
  /**
   * The step that `verifyTotp()` last returned for this user. Codes of that
   * step and earlier are refused, so each works once.
   */
  after?: number | null | undefined;
  /** How many steps of 30 seconds a clock may be off by, either way. Defaults to 1. */
  window?: number;
}

/** Recovery codes, from `createRecoveryCodes()`. */
export interface RecoveryCodes {
  /** The codes to show the user, once. */
  readonly codes: readonly string[];
  /** What to store. */
  readonly hashes: readonly string[];
}

const SECRET_BYTES = 20;
const LEAST_SECRET_BYTES = 16;
const STEP_SECONDS = 30;
const DIGITS = 6;
const RECOVERY_BYTES = 10;

/** A new secret for one user's authenticator app, as base32. Store it encrypted. */
export function createTotpSecret(): string {
  return toBase32(randomBytes(SECRET_BYTES));
}

/** The `otpauth://` link to show as a QR code, for an authenticator app to scan. */
export function totpUri(
  secret: string,
  { issuer, account }: { issuer: string; account: string },
): string {
  totpKey(secret);
  if (issuer.includes(':') || account.includes(':')) {
    throw new TypeError(
      'totpUri() takes an issuer and account without a colon.',
    );
  }
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
}

/**
 * Checks a six-digit code from an authenticator app. Returns the time step it
 * belongs to, or undefined when it is wrong. Store the step and pass it as
 * `after` the next time, so that a code cannot be used twice.
 *
 * ```ts
 * const step = verifyTotp(body.code, user.totpSecret, { after: user.totpStep });
 * if (step === undefined) {
 *   throw unauthorized('The code is wrong.');
 * }
 * await users.update({ id: user.id }, { totpStep: step });
 * ```
 */
export function verifyTotp(
  code: string,
  secret: string,
  options: VerifyTotpOptions = {},
): number | undefined {
  const key = totpKey(secret);
  const window = checkedWindow(options.window ?? 1);
  const given = Buffer.from(code.replaceAll(/\s/g, ''));
  const now = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  const after = options.after ?? -1;
  let matched: number | undefined;
  for (let step = now - window; step <= now + window; step += 1) {
    const expected = Buffer.from(codeAt(key, step));
    const same =
      given.byteLength === expected.byteLength &&
      timingSafeEqual(given, expected);
    if (same && step > after) {
      matched = step;
    }
  }
  return matched;
}

/**
 * The code that an authenticator app shows for a secret, for tests.
 *
 * ```ts
 * await client.post('/account/sign-in/code', { challenge, code: totpCode(secret) });
 * ```
 */
export function totpCode(secret: string, at = new Date()): string {
  return codeAt(
    totpKey(secret),
    Math.floor(at.getTime() / 1000 / STEP_SECONDS),
  );
}

/**
 * Codes for signing in without the authenticator app, each to be used once.
 * Show `codes` to the user and store only `hashes`.
 */
export function createRecoveryCodes(count = 10): RecoveryCodes {
  const codes = Array.from({ length: count }, () =>
    (toBase32(randomBytes(RECOVERY_BYTES)).match(/.{4}/g) ?? []).join('-'),
  );
  return { codes, hashes: codes.map((code) => recoveryHash(code)) };
}

/** The one of `hashes` that `code` belongs to, to delete from the store, or undefined when it is wrong. */
export function matchRecoveryCode(
  code: string,
  hashes: readonly string[],
): string | undefined {
  const hash = recoveryHash(code);
  return hashes.find((stored) => stored === hash);
}

function recoveryHash(code: string): string {
  return createHash('sha256')
    .update(code.replaceAll(/[\s-]/g, '').toUpperCase())
    .digest('base64url');
}

function codeAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest.readUInt8(digest.byteLength - 1) % 16;
  const number = digest.readUInt32BE(offset) % 2 ** 31;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

function totpKey(secret: string): Buffer {
  const key = fromBase32(secret);
  if (key === undefined || key.byteLength < LEAST_SECRET_BYTES) {
    throw new TypeError(
      `A TOTP secret is at least ${LEAST_SECRET_BYTES} bytes as base32, such as createTotpSecret() makes.`,
    );
  }
  return key;
}

function checkedWindow(window: number): number {
  if (!Number.isSafeInteger(window) || window < 0 || window > 10) {
    throw new TypeError(
      `verifyTotp() takes a window of 0 to 10 steps, not ${window}.`,
    );
  }
  return window;
}
