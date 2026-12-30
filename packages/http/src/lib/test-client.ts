import type { Application } from '@tessellation/core';

import { fetchInMemory } from './memory-exchange.js';
import { HttpServer } from './server.js';
import type { TestBody, TestQuery } from './testing.js';

export interface TestRequestOptions {
  /** Query parameters, appended to any query string in the path. */
  query?: TestQuery;
  headers?: Record<string, string>;
  /** The body: text or bytes, sent as-is, or a form, sent with its content type unless one is set. */
  body?: TestBody;
  /** A value sent as a JSON body, with `content-type: application/json` unless set. */
  json?: unknown;
  /** The client address the server sees. Defaults to `127.0.0.1`. */
  remoteAddress?: string;
  /** Aborting it is like the client disconnecting: `fetch()` rejects, or reading the body does. */
  signal?: AbortSignal;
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

  /**
   * Sends a request, as `fetch` would, to a path such as `/users?page=2`. It
   * resolves once the headers are known, and the body can be read as it comes.
   * Cancelling the body is like the client disconnecting.
   */
  async fetch(
    path: string,
    { signal, ...options }: TestFetchOptions = {},
  ): Promise<Response> {
    const headers = { ...this.defaults.headers, ...options.headers };
    return fetchInMemory(
      this.app.get(HttpServer),
      { ...options, path, headers },
      signal,
    );
  }

  get(path: string, options?: TestRequestOptions): Promise<Response> {
    return this.fetch(path, { ...options, method: 'GET' });
  }

  delete(path: string, options?: TestRequestOptions): Promise<Response> {
    return this.fetch(path, { ...options, method: 'DELETE' });
  }

  /** Sends a POST request with `json` as its JSON body. */
  post(
    path: string,
    json?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...withJson(options, json), method: 'POST' });
  }

  /** Sends a PUT request with `json` as its JSON body. */
  put(
    path: string,
    json?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...withJson(options, json), method: 'PUT' });
  }

  /** Sends a PATCH request with `json` as its JSON body. */
  patch(
    path: string,
    json?: unknown,
    options?: TestRequestOptions,
  ): Promise<Response> {
    return this.fetch(path, { ...withJson(options, json), method: 'PATCH' });
  }

  /** A client that also sends `headers`, such as another user's credentials. */
  withHeaders(headers: Record<string, string>): TestClient {
    return new TestClient(this.app, {
      headers: { ...this.defaults.headers, ...headers },
    });
  }
}

function withJson(
  options: TestRequestOptions | undefined,
  json: unknown,
): TestRequestOptions {
  return json === undefined ? { ...options } : { ...options, json };
}
