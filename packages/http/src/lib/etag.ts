import { hash } from 'node:crypto';

const cache = new WeakMap<Uint8Array, string>();

/** A weak ETag for a body (weak, because compression changes the bytes sent). */
export function weakEtag(body: string | Uint8Array): string {
  if (typeof body === 'string') {
    return `W/"${hash('sha1', body, 'base64url')}"`;
  }
  let tag = cache.get(body);
  if (tag === undefined) {
    tag = `W/"${hash('sha1', body, 'base64url')}"`;
    cache.set(body, tag);
  }
  return tag;
}

/** Whether an If-None-Match header matches an ETag (weak comparison). */
export function etagMatches(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  if (ifNoneMatch === undefined) {
    return false;
  }
  if (ifNoneMatch.trim() === '*') {
    return true;
  }
  const target = stripWeak(etag);
  return ifNoneMatch
    .split(',')
    .some((candidate) => stripWeak(candidate.trim()) === target);
}

function stripWeak(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}
