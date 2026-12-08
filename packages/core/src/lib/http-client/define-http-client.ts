import { provideConfig } from '../config/config-section.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { HttpClientsConfig, type HttpClientSettings } from './config.js';
import { HttpClient } from './http-client.js';
import type { HttpClientHeaders, HttpClientOptions } from './options.js';

/** A client token: `inject(Weather)` returns its `HttpClient`. */
export interface HttpClientDefinition extends InjectionToken<HttpClient> {
  readonly clientName: string;
}

/**
 * Defines an HTTP client, configured under `httpClients.<name>`. List it with
 * {@link provideHttpClient} to use it.
 *
 * ```ts
 * export const Weather = defineHttpClient('weather');
 *
 * const forecast = await inject(Weather).get('/forecast', {
 *   query: { city },
 *   schema: Forecast,
 * });
 * ```
 */
export function defineHttpClient(name: string): HttpClientDefinition {
  if (!/^[A-Za-z][\w-]*$/.test(name)) {
    throw new Error(
      `Invalid HTTP client name "${name}". Use letters, digits, "_" and "-", starting with a letter.`,
    );
  }
  const token = new InjectionToken<HttpClient>(`HttpClient(${name})`, {
    hint: `List provideHttpClient() for "${name}" in providers.`,
  });
  return Object.assign(token, { clientName: name });
}

/**
 * Provides a client defined with {@link defineHttpClient}. `options` are
 * defaults that `httpClients.<name>` in the configuration overrides.
 *
 * ```ts
 * provideHttpClient(Weather, {
 *   baseUrl: 'https://api.weather.example',
 *   timeout: '5s',
 * })
 * ```
 */
export function provideHttpClient(
  client: HttpClientDefinition,
  options: Omit<HttpClientOptions, 'name'> = {},
): Provider[] {
  const name = client.clientName;
  return [
    provideConfig(HttpClientsConfig),
    provide(client, {
      useFactory: () =>
        new HttpClient(
          withSettings(name, options, inject(HttpClientsConfig)[name] ?? {}),
        ),
    }),
  ];
}

function withSettings(
  name: string,
  options: Omit<HttpClientOptions, 'name'>,
  { headers, circuitBreaker, ...settings }: HttpClientSettings,
): HttpClientOptions {
  return {
    ...options,
    ...settings,
    name,
    ...(circuitBreaker === undefined
      ? {}
      : { circuitBreaker: { ...options.circuitBreaker, ...circuitBreaker } }),
    ...(headers === undefined
      ? {}
      : { headers: mergeHeaders(options.headers, headers) }),
  };
}

function mergeHeaders(
  code: HttpClientHeaders | undefined,
  configured: Readonly<Record<string, string>>,
): HttpClientHeaders {
  if (typeof code === 'function') {
    return async () => ({
      ...lowerCase(await code()),
      ...lowerCase(configured),
    });
  }
  return { ...lowerCase(code ?? {}), ...lowerCase(configured) };
}

function lowerCase(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}
