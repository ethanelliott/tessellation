import type { HttpSettings } from './config.js';

/**
 * Headers added to every response that does not already set them. The
 * defaults suit a JSON API: no MIME sniffing, no framing, no referrers.
 */
export function securityHeaders(
  options: HttpSettings['securityHeaders'],
): [string, string][] {
  const headers: [string, string][] = [
    ['x-content-type-options', 'nosniff'],
    ['x-frame-options', options.frameOptions],
    ['referrer-policy', options.referrerPolicy],
    ['cross-origin-opener-policy', 'same-origin'],
  ];
  if (options.hsts > 0) {
    headers.push([
      'strict-transport-security',
      `max-age=${Math.floor(options.hsts / 1000)}; includeSubDomains`,
    ]);
  }
  if (options.contentSecurityPolicy !== undefined) {
    headers.push(['content-security-policy', options.contentSecurityPolicy]);
  }
  return headers;
}
