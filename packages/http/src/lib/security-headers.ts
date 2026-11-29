export interface SecurityHeaderOptions {
  /**
   * `strict-transport-security` max-age in milliseconds, such as 180 days.
   * Off unless set; only enable it when the API is served over HTTPS.
   */
  hsts?: number;
  /** `x-frame-options`. Defaults to DENY. */
  frameOptions?: 'DENY' | 'SAMEORIGIN';
  /** `referrer-policy`. Defaults to no-referrer. */
  referrerPolicy?: string;
  /** `content-security-policy`. Off unless set. */
  contentSecurityPolicy?: string;
}

/**
 * Headers added to every response that does not already set them. The
 * defaults suit a JSON API: no MIME sniffing, no framing, no referrers.
 */
export function securityHeaders(
  options: SecurityHeaderOptions = {},
): [string, string][] {
  const headers: [string, string][] = [
    ['x-content-type-options', 'nosniff'],
    ['x-frame-options', options.frameOptions ?? 'DENY'],
    ['referrer-policy', options.referrerPolicy ?? 'no-referrer'],
    ['cross-origin-opener-policy', 'same-origin'],
  ];
  if (options.hsts !== undefined && options.hsts > 0) {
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
