import { Encryption, inject, settings } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { annotate } from './annotate.js';
import { VERIFIES_SENDER } from './auth/provide-auth.js';
import { documentErrors } from './documented-errors.js';
import { forbidden } from './errors.js';
import type { HttpRequest } from './request.js';
import type { Middleware } from './routes.js';
import { urlFor, type UrlParams } from './urls.js';

const EXPIRES = 'expires';
const SIGNATURE = 'signature';

/** Options of `signedUrl()`. */
export interface SignedUrlOptions {
  /** How long the URL works. */
  expiresIn: settings.Duration;
  params?: UrlParams;
  /** Query parameters, which cannot be changed either. */
  query?: UrlParams;
  /** The method it is for. Defaults to GET. */
  method?: string;
}

/**
 * The path of a route, as `urlFor()` gives it, that works for a while and
 * cannot be changed: for whoever has the link, signed in or not. Guard the
 * route with `signed()`. Needs `provideEncryption()`.
 *
 * ```ts
 * publicUrl(signedUrl('invoice', { params: { id }, expiresIn: '7d' }));
 * ```
 */
export function signedUrl(
  name: string,
  { expiresIn, params, query = {}, method = 'GET' }: SignedUrlOptions,
): string {
  for (const reserved of [EXPIRES, SIGNATURE]) {
    if (Object.hasOwn(query, reserved)) {
      throw new Error(
        `signedUrl() adds the query parameter "${reserved}" itself.`,
      );
    }
  }
  const lifetime = settings.toMilliseconds(expiresIn, 'signedUrl() expiresIn');
  const url = urlFor(name, params, {
    ...query,
    [EXPIRES]: Math.ceil((Date.now() + lifetime) / 1000),
  });
  const [path = '', search = ''] = url.split('?', 2);
  const signature = inject(Encryption).sign(
    signedText(method, path, new URLSearchParams(search)),
    PURPOSE,
  );
  return `${url}&${SIGNATURE}=${signature}`;
}

dependsOn(signedUrl, Encryption);

const PURPOSE = 'http signed url';

function signedText(
  method: string,
  path: string,
  query: URLSearchParams,
): string {
  const entries = [...query].filter(([name]) => name !== SIGNATURE);
  const sorted = entries.map((entry) => JSON.stringify(entry)).toSorted();
  return JSON.stringify([method, path, sorted]);
}

/**
 * Lets only requests through whose URL `signedUrl()` made for this method,
 * and that has not expired. Others get a 403.
 *
 * ```ts
 * r.get('/:id', { name: 'invoice', middleware: [signed()], handler });
 * ```
 */
export function signed(): Middleware {
  const check = annotate(
    ({ request }, next) => {
      checkSignature(request);
      return next();
    },
    { [VERIFIES_SENDER]: true },
  );
  return documentErrors(check, {
    403: 'The link is not valid, or has expired.',
  });
}

dependsOn(signed, Encryption);

function checkSignature(request: HttpRequest): void {
  const query = new URLSearchParams(request.queryString);
  const signature = query.get(SIGNATURE);
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  if (
    signature === null ||
    !inject(Encryption).verify(
      signedText(method, request.path, query),
      signature,
      PURPOSE,
    )
  ) {
    throw forbidden('This link is not valid.', { code: 'invalid_link' });
  }
  if (Number(query.get(EXPIRES)) * 1000 <= Date.now()) {
    throw forbidden('This link has expired.', { code: 'expired_link' });
  }
}
