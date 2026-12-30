import type { Application } from '@tessellation/core';

import { TestClient, type TestClientOptions } from './lib/test-client.js';

export { totpCode } from './lib/auth/one-time-codes.js';
export {
  type TestIssuer,
  testIssuer,
  type TestIssuerOptions,
  type TestTokenOptions,
} from './lib/auth/test-issuer.js';
export {
  type TestClient,
  type TestClientOptions,
  type TestFetchOptions,
  type TestRequestOptions,
} from './lib/test-client.js';
export {
  readJson,
  type TestBody,
  type TestJson,
  type TestQuery,
  type TestRequestInit,
  type TestResponse,
} from './lib/testing.js';

/**
 * A client that sends requests through the application's HTTP pipeline in
 * memory, with no socket, and answers with standard `Response`s. The
 * application must be started. An application from `createTestApplication()`
 * opens no port unless its config sets `http.transport`.
 *
 * A response arrives as soon as its headers are known, and its body can be
 * read as it comes. Cancelling the body, or aborting the request's `signal`,
 * is like the client disconnecting.
 *
 * ```ts
 * const client = testClient(app, { headers: { 'x-api-key': key } });
 * const response = await client.post('/api/projects', { name: 'Launch' });
 * expect(response.status).toBe(201);
 * expect(await response.json()).toMatchObject({ name: 'Launch' });
 * ```
 */
export function testClient(
  app: Application,
  options?: TestClientOptions,
): TestClient {
  return new TestClient(app, options);
}

/**
 * A `fetch` that sends each request through the application's HTTP pipeline
 * in memory, as `testClient()` does. Pass it to `createClient()` to test an
 * application through its typed client.
 *
 * ```ts
 * const api = createClient<typeof projectRoutes>('http://test/api', {
 *   fetch: testFetch(app),
 * });
 * expect(await api.get('/projects')).toHaveLength(0);
 * ```
 */
export function testFetch(
  app: Application,
  options?: TestClientOptions,
): (request: Request) => Promise<Response> {
  const client = new TestClient(app, options);
  return async (request) => {
    const url = new URL(request.url);
    const body =
      request.body === null
        ? undefined
        : new Uint8Array(await request.arrayBuffer());
    return client.fetch(`${url.pathname}${url.search}`, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body,
      signal: request.signal,
    });
  };
}
