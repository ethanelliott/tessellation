import { defineConfig, settings } from '@tessellation/core';

const path = settings.string(/^\/\S*$/, 'a path starting with "/"');

const httpShape = {
  /** Port to listen on. Defaults to 8080; 0 picks a free port. */
  port: settings.integer(0, 65_535),
  /** Interface to bind. Defaults to all interfaces. */
  host: settings.string(/\S/, 'a host name or address'),
  /**
   * `uws` (uWebSockets.js, fastest), `node` (`node:http`, no native code) or
   * `auto` (the default): `uws` when it can be loaded, otherwise `node`.
   */
  transport: settings.oneOf(['auto', 'uws', 'node']),
  /** Maximum request body size. Defaults to 1mb. */
  bodyLimit: settings.size(),
  /** Log every request at info level. Defaults to false. */
  accessLog: settings.boolean(),
  docs: settings.nested({
    /** Serve Swagger UI and the OpenAPI document. Defaults to true. */
    enabled: settings.boolean(),
    /** Where Swagger UI is served. Defaults to /docs. */
    path,
    title: settings.string(),
    version: settings.string(),
    description: settings.string(),
  }),
};

/** Settings under the `http` config section. */
export type HttpSettings = settings.Settings<typeof httpShape>;

/**
 * The `http` config section, registered by `provideHttp()`. Its values take
 * precedence over the options passed in code.
 *
 * ```yaml
 * http:
 *   port: ${env:PORT:-8080}
 *   bodyLimit: 5mb
 *   docs:
 *     enabled: false
 * ```
 */
export const HttpConfig = defineConfig('http', settings.schema(httpShape));
