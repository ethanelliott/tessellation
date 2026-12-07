import type { Application } from '@tessellation/core';

import { HttpServer } from './server.js';
import type { TestRequestInit, TestResponse } from './testing.js';

export interface TestRequestOptions {
  headers?: Record<string, string>;
  /** A string or bytes are sent as-is; anything else as JSON. */
  body?: unknown;
  /** The client address the server sees. Defaults to `127.0.0.1`. */
  remoteAddress?: string;
}

export interface TestFetchOptions extends TestRequestOptions {
  /** Defaults to `GET`. */
  method?: string;
}

export interface TestClientOptions {
  /** Headers sent with every request, such as credentials. */
  headers?: Record<string, string>;
}

/** Sends requests through an application's HTTP pipeline in memory. Create one with `testClient()`. */
export class TestClient {
  constructor(
    private readonly app: Application,
    private readonly defaults: TestClientOptions = {},
  ) {}

  /** Sends a request, as `fetch` would, to a path such as `/users?page=2`. */
  async fetch(path: string, options: TestFetchOptions = {}): Promise<Response> {
    const init: TestRequestInit = {
      ...options,
      path,
      headers: { ...this.defaults.headers, ...options.headers },
    };
    return toResponse(await this.app.get(HttpServer).request(init));
  }

  get(path: string, options?: TestRequestOptions): Promise<Response> {
    return this.fetch(path, { ...options, method: 'GET' });
  }

  delete(path: string, options?: TestRequestOptions): Promise<Response> {
    return this.fetch(path, { ...options, method: 'DELETE' });
  }

  post(
    path: string,
    body?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...options, body, method: 'POST' });
  }

  put(
    path: string,
    body?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...options, body, method: 'PUT' });
  }

  patch(
    path: string,
    body?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...options, body, method: 'PATCH' });
  }

  /** A client that also sends `headers`, such as another user's credentials. */
  withHeaders(headers: Record<string, string>): TestClient {
    return new TestClient(this.app, {
      headers: { ...this.defaults.headers, ...headers },
    });
  }
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function toResponse(response: TestResponse): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (name !== 'set-cookie') {
      headers.set(name, value);
    }
  }
  for (const cookie of response.cookies) {
    headers.append('set-cookie', cookie);
  }
  const body = NULL_BODY_STATUSES.has(response.status)
    ? null
    : new Uint8Array(response.body);
  return new Response(body, { status: response.status, headers });
}
