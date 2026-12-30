import type { HttpSettings } from './config.js';
import type { CorsPolicy } from './cors.js';

type Units = readonly (readonly [string, number])[];

const DURATION_UNITS: Units = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1000],
  ['ms', 1],
];

const SIZE_UNITS: Units = [
  ['gb', 1024 ** 3],
  ['mb', 1024 ** 2],
  ['kb', 1024],
  ['b', 1],
];

const DEFAULT_RATE_WINDOW = 60_000;

function inUnits(value: number, units: Units): string {
  const [name, size] = units.find(([, unit]) => value % unit === 0) ?? [
    'ms',
    1,
  ];
  return `${value / size}${name}`;
}

function duration(milliseconds: number): string | false {
  return milliseconds === 0 ? false : inUnits(milliseconds, DURATION_UNITS);
}

function globalRateLimit(settings: HttpSettings): string | false {
  const { rateLimits } = settings;
  const global = Object.hasOwn(rateLimits, 'global')
    ? rateLimits['global']
    : undefined;
  if (global?.limit === undefined) {
    return false;
  }
  const window = inUnits(global.window ?? DEFAULT_RATE_WINDOW, DURATION_UNITS);
  return `${global.limit}/${window}`;
}

function headers(settings: HttpSettings): Record<string, unknown> {
  const { securityHeaders: headers } = settings;
  if (!headers.enabled) {
    return { securityHeaders: false };
  }
  return {
    securityHeaders: true,
    hsts: duration(headers.hsts),
    csp: headers.contentSecurityPolicy !== undefined,
  };
}

function routeCors(policies: readonly CorsPolicy[]): readonly object[] | false {
  return (
    policies.length > 0 &&
    policies.map(({ name, allowedOrigins, credentials }) => ({
      name,
      origins: allowedOrigins.length > 0 && allowedOrigins,
      corsCredentials: credentials,
    }))
  );
}

export function securitySummary(
  settings: HttpSettings,
  auth: readonly string[],
  corsOfRoutes: readonly CorsPolicy[],
): Record<string, unknown> {
  const { cors, docs, errors } = settings;
  return {
    cors: cors.origins.length === 0 ? false : cors.origins,
    corsCredentials: cors.credentials,
    corsOfRoutes: routeCors(corsOfRoutes),
    docs: docs.enabled ? docs.path : false,
    auth: auth.length === 0 ? false : auth,
    tls: settings.tls !== undefined,
    trustProxy: settings.trustProxy,
    ...headers(settings),
    requestTimeout: duration(settings.requestTimeout),
    bodyLimit: inUnits(settings.bodyLimit, SIZE_UNITS),
    rateLimit: globalRateLimit(settings),
    exposeInternalErrors: errors.exposeInternal,
    errorStacks: errors.stack,
  };
}
