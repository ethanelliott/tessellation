import { provideConfig } from '../config/config-section.js';
import { inject } from '../di/inject.js';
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
 * Defines an HTTP client. `httpClients.<name>` in the configuration overrides
 * these options, once `provideHttpClients()` is listed.
 *
 * ```ts
 * export const Weather = defineHttpClient('weather', {
 *   baseUrl: 'https://api.weather.example',
 *   timeout: '5s',
 * });
 *
 * const forecast = await inject(Weather).get('/forecast', {
 *   query: { city },
 *   schema: Forecast,
 * });
 * ```
 */
export function defineHttpClient(
  name: string,
  options: Omit<HttpClientOptions, 'name'> = {},
): HttpClientDefinition {
  if (!/^[A-Za-z][\w-]*$/.test(name)) {
    throw new Error(
      `Invalid HTTP client name "${name}". Use letters, digits, "_" and "-", starting with a letter.`,
    );
  }
  const token = new InjectionToken<HttpClient>(`HttpClient(${name})`, {
    factory: () => {
      const settings =
        inject(HttpClientsConfig, { optional: true })?.[name] ?? {};
      return new HttpClient(withSettings(name, options, settings));
    },
  });
  return Object.assign(token, { clientName: name });
}

/** Registers the `httpClients` config section, which configures clients by name. */
export function provideHttpClients(): Provider[] {
  return provideConfig(HttpClientsConfig);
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
