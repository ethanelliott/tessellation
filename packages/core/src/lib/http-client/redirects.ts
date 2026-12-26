export const REDIRECTS = new Set([301, 302, 303, 307, 308]);
export const CREDENTIALS = ['authorization', 'cookie', 'proxy-authorization'];
const MOST_REDIRECTS = 20;
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
];

export interface Sent {
  readonly url: URL;
  readonly init: RequestInit & { readonly headers: Headers };
}

export async function followRedirects(
  fetch: typeof globalThis.fetch,
  first: Sent,
  keptToOrigin: readonly string[],
): Promise<Response> {
  let request = first;
  for (let redirects = 0; ; redirects += 1) {
    const { url, init } = request;
    const response = await fetch(url, { ...init, redirect: 'manual' });
    const location = response.headers.get('location');
    if (location === null || !REDIRECTS.has(response.status)) {
      return response;
    }
    await response.body?.cancel();
    if (redirects >= MOST_REDIRECTS) {
      throw new TypeError(`${url.href} redirected too often.`);
    }
    const next = new URL(location, url);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new TypeError(`${url.href} redirected to a ${next.protocol} URL.`);
    }
    request = {
      url: next,
      init: redirected(
        init,
        response.status,
        next.origin === url.origin ? [] : [...CREDENTIALS, ...keptToOrigin],
      ),
    };
  }
}

function redirected(
  init: Sent['init'],
  status: number,
  withheld: readonly string[],
): Sent['init'] {
  const headers = new Headers(init.headers);
  for (const name of withheld) {
    headers.delete(name);
  }
  if (!becomesGet(init.method ?? 'GET', status)) {
    if (init.body instanceof ReadableStream) {
      throw new TypeError('A streamed body cannot be sent again elsewhere.');
    }
    return { ...init, headers };
  }
  for (const name of BODY_HEADERS) {
    headers.delete(name);
  }
  return { ...init, method: 'GET', headers, body: undefined };
}

function becomesGet(method: string, status: number): boolean {
  return status === 303
    ? method !== 'GET' && method !== 'HEAD'
    : method === 'POST' && (status === 301 || status === 302);
}
