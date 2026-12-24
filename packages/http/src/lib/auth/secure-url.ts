export function secureUrl(url: string, purpose: string): string {
  const { protocol } = new URL(url);
  if (protocol !== 'https:' && !(protocol === 'http:' && isLoopback(url))) {
    throw new Error(`${purpose} over HTTPS only, not from ${url}.`);
  }
  return url;
}

function isLoopback(url: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
}
