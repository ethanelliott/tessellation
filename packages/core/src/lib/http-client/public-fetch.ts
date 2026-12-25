import {
  Agent as HttpAgent,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { AllowedAddresses } from './public-address.js';

const MOST_REDIRECTS = 10;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const WITHOUT_BODY = new Set([204, 205, 304]);
const CREDENTIALS = ['authorization', 'cookie', 'proxy-authorization'];

/** Options of `publicFetch()`. */
export interface PublicFetchOptions {
  /** Private addresses to allow after all, such as `10.1.2.3` or `10.1.0.0/16`. */
  allow?: readonly string[];
}

/**
 * A `fetch` for URLs that come from users, such as of their webhooks or of an
 * image to import. It connects only to addresses on the public internet, so
 * that nobody can have the server read from its own network, and otherwise
 * throws a `PrivateAddressError`. The address is checked as the connection is
 * made, and again for every redirect.
 *
 * ```ts
 * export const Images = defineHttpClient('images');
 *
 * provideHttpClient(Images, { fetch: publicFetch() })
 * ```
 */
export function publicFetch({
  allow = [],
}: PublicFetchOptions = {}): typeof fetch {
  const connections = new PublicConnections(new AllowedAddresses(allow));
  return async (input, init) => connections.fetch(new Request(input, init));
}

class PublicConnections {
  private readonly http = new HttpAgent({ keepAlive: true });
  private readonly https = new HttpsAgent({ keepAlive: true });

  constructor(private readonly addresses: AllowedAddresses) {}

  async fetch(first: Request): Promise<Response> {
    let request = first;
    for (let redirects = 0; ; redirects += 1) {
      const response = await this.send(request);
      const location = response.headers.get('location');
      if (
        location === null ||
        !REDIRECTS.has(response.status) ||
        request.redirect === 'manual'
      ) {
        return response;
      }
      await response.body?.cancel();
      if (request.redirect === 'error' || redirects >= MOST_REDIRECTS) {
        throw new TypeError(
          `${request.url} redirected ${request.redirect === 'error' ? 'to' : 'too often, last to'} ${location}.`,
        );
      }
      request = redirected(request, response.status, location);
    }
  }

  private async send(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new TypeError(`Only http and https URLs work, not ${url.href}.`);
    }
    this.addresses.checkHost(url.hostname);
    const { promise, resolve, reject } =
      Promise.withResolvers<IncomingMessage>();
    const options: RequestOptions = {
      method: request.method,
      headers: headersOf(request),
      lookup: this.addresses.lookup,
      signal: request.signal,
    };
    const outgoing =
      url.protocol === 'https:'
        ? httpsRequest(url, { ...options, agent: this.https })
        : httpRequest(url, { ...options, agent: this.http });
    outgoing.on('response', resolve).on('error', reject);
    if (request.body === null) {
      outgoing.end();
    } else {
      pipeline(Readable.fromWeb(request.body), outgoing).catch(reject);
    }
    return responseOf(await promise);
  }
}

function headersOf(request: Request): Record<string, string> {
  return {
    'accept-encoding': 'identity',
    'user-agent': 'tessellation',
    ...Object.fromEntries(request.headers),
  };
}

function responseOf(incoming: IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, values] of Object.entries(incoming.headersDistinct)) {
    for (const value of values ?? []) {
      headers.append(name, value);
    }
  }
  const status = incoming.statusCode ?? 0;
  const empty = WITHOUT_BODY.has(status);
  if (empty) {
    incoming.resume();
  }
  return new Response(empty ? null : Readable.toWeb(incoming), {
    status,
    statusText: incoming.statusMessage ?? '',
    headers,
  });
}

function redirected(
  request: Request,
  status: number,
  location: string,
): Request {
  const url = new URL(location, request.url);
  const headers = new Headers(request.headers);
  if (url.origin !== new URL(request.url).origin) {
    for (const name of CREDENTIALS) {
      headers.delete(name);
    }
  }
  const keepsMethod =
    request.method === 'GET' ||
    request.method === 'HEAD' ||
    status === 307 ||
    status === 308;
  if (keepsMethod && request.body !== null) {
    throw new TypeError(
      `${request.url} redirected a request with a body to ${url.href}. Send it there instead.`,
    );
  }
  for (const name of ['content-length', 'content-type']) {
    headers.delete(name);
  }
  return new Request(url, {
    method: keepsMethod ? request.method : 'GET',
    headers,
    redirect: request.redirect,
    signal: request.signal,
  });
}
