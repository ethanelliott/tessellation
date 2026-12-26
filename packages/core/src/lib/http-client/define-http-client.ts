import { provideConfig } from '../config/config-section.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { isPlainObject } from '../util/objects.js';
import { HttpClientsConfig, type HttpClientSettings } from './config.js';
import { HttpClient } from './http-client.js';
import type {
  ConcurrencyOptions,
  HttpClientHeaders,
  HttpClientOptions,
} from './options.js';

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
 * defaults for `httpClients.<name>`: they may contain placeholders, are
 * validated on start, and are overridden by the configuration.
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
    provideConfig(HttpClientsConfig, { [name]: configurable(options) }),
    provide(client, {
      useFactory: () =>
        new HttpClient(
          withSettings(name, options, inject(HttpClientsConfig)[name] ?? {}),
        ),
    }),
  ];
}

function configurable(options: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options)
      .filter(([, value]) => !isCodeOnly(value))
      .map(([key, value]: [string, unknown]) => [
        key,
        isPlainObject(value) ? configurable(value) : value,
      ]),
  );
}

function isCodeOnly(value: unknown): boolean {
  return typeof value === 'function' || value === Number.POSITIVE_INFINITY;
}

function withSettings(
  name: string,
  options: Omit<HttpClientOptions, 'name'>,
  { headers, circuitBreaker, concurrency, ...settings }: HttpClientSettings,
): HttpClientOptions {
  return {
    ...options,
    ...settings,
    name,
    ...(circuitBreaker === undefined
      ? {}
      : { circuitBreaker: { ...options.circuitBreaker, ...circuitBreaker } }),
    ...concurrencyFor(name, options.concurrency, concurrency),
    ...(headers === undefined
      ? {}
      : { headers: mergeHeaders(options.headers, headers) }),
  };
}

function concurrencyFor(
  name: string,
  code: ConcurrencyOptions | undefined,
  configured: HttpClientSettings['concurrency'],
): Pick<HttpClientOptions, 'concurrency'> {
  const max = configured?.max ?? code?.max;
  if (max !== undefined) {
    return { concurrency: { ...code, ...configured, max } };
  }
  if (configured !== undefined) {
    throw new Error(
      `httpClients.${name}.concurrency needs max: how many requests may be out at once.`,
    );
  }
  return {};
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
