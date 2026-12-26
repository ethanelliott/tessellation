import { createHash, randomInt } from 'node:crypto';

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LENGTH = 43;
const HINT_LENGTH = 4;

export function newKey(prefix: string): string {
  const secret = Array.from({ length: LENGTH }, () =>
    ALPHABET.charAt(randomInt(ALPHABET.length)),
  );
  return `${prefix}_${secret.join('')}`;
}

export function looksLikeKey(prefix: string, key: string): boolean {
  return (
    key.startsWith(`${prefix}_`) && key.length === prefix.length + 1 + LENGTH
  );
}

export function hashOf(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function hintOf(key: string): string {
  return key.slice(-HINT_LENGTH);
}
