import { RESERVED } from './local-backend.js';

const LONGEST = 900;

export function checkedKey(key: string): string {
  const segments = key.split('/');
  const wrong =
    Buffer.byteLength(key) > LONGEST ||
    // eslint-disable-next-line no-control-regex -- control characters are what this refuses.
    /[\u0000-\u001F\u007F\\]/.test(key) ||
    !key.isWellFormed() ||
    segments[0] === RESERVED ||
    segments.some((part) => part === '' || part === '.' || part === '..');
  if (wrong) {
    throw new TypeError(
      `${JSON.stringify(key)} cannot name a stored file. Use up to ${LONGEST} bytes such as "avatars/7.png".`,
    );
  }
  return key;
}
