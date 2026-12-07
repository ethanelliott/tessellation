import type { Application } from '@tessellation/core';

import { TestClient, type TestClientOptions } from './lib/test-client.js';

export {
  type TestClient,
  type TestClientOptions,
  type TestFetchOptions,
  type TestRequestOptions,
} from './lib/test-client.js';
export type { TestRequestInit, TestResponse } from './lib/testing.js';

/**
 * A client that sends requests through the application's HTTP pipeline in
 * memory, with no socket, and answers with standard `Response`s. The
 * application must be started; with `http.transport: none` it opens no port.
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
