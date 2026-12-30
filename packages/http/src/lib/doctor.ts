import {
  type DoctorCheck,
  type DoctorFinding,
  inject,
} from '@tessellation/core';

import { SECURED, VERIFIES_SENDER } from './auth/provide-auth.js';
import { reviewOf } from './auth/strategy-review.js';
import { AUTH_STRATEGIES } from './auth/strategy.js';
import type { CompiledRoute } from './compile.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { WRITE_METHODS } from './for-methods.js';

const SHOWN_ROUTES = 8;

export const settingsCheck: DoctorCheck = {
  name: 'the HTTP settings',
  run: () => {
    const settings = inject(HttpConfig);
    return [
      ...errorFindings(settings),
      ...corsFindings(settings),
      ...headerFindings(settings),
      ...trafficFindings(settings),
    ];
  },
};

interface RoutesToCheck {
  readonly openRoutes: () => readonly string[];
  readonly openCors: () => readonly string[];
}

export function routesCheck(server: () => RoutesToCheck): DoctorCheck {
  return {
    name: 'the routes',
    run: () => {
      const strategies = inject(AUTH_STRATEGIES, { optional: true }) ?? [];
      const routes = server();
      return [
        ...routes.openCors().map((name) => anyWebsite(name)),
        ...openRoutes(routes.openRoutes(), strategies.length > 0),
        ...strategies.flatMap((strategy) => reviewOf(strategy)),
      ];
    },
  };
}

export function changesDataOpenly({
  method,
  middleware,
}: CompiledRoute): boolean {
  return (
    WRITE_METHODS.includes(method) &&
    !middleware.some((entry) => SECURED in entry || VERIFIES_SENDER in entry)
  );
}

function errorFindings({ errors, docs }: HttpSettings): DoctorFinding[] {
  return found([
    errors.exposeInternal && {
      level: 'problem',
      message:
        'Error replies tell clients what went wrong inside (http.errors.exposeInternal).',
      fix: 'Turn it off. The log and the request id in the reply lead you to the cause.',
    },
    errors.stack && {
      level: 'problem',
      message: 'Error replies include stack traces (http.errors.stack).',
      fix: 'Turn it off.',
    },
    docs.enabled && {
      level: 'advice',
      message: `Anyone can read the API's documentation at ${docs.path} (http.docs.enabled).`,
      fix: 'Turn it off, unless the API is public.',
    },
  ]);
}

function corsFindings({ cors }: HttpSettings): DoctorFinding[] {
  return found([
    cors.credentials && cors.origins.includes('*') && anyWebsite('http.cors'),
  ]);
}

function anyWebsite(name: string): DoctorFinding {
  return {
    level: 'problem',
    message: `Any website can send requests with your users' cookies and read the replies (${name}).`,
    fix: 'List the origins to allow in its origins.',
  };
}

function headerFindings({
  securityHeaders: { enabled, hsts, contentSecurityPolicy },
}: HttpSettings): DoctorFinding[] {
  if (!enabled) {
    return [
      {
        level: 'advice',
        message: 'Security headers are off (http.securityHeaders.enabled).',
        fix: 'Turn them on, unless a proxy adds them.',
      },
    ];
  }
  return found([
    hsts === 0 && {
      level: 'advice',
      message:
        'Browsers may still try plain HTTP first (http.securityHeaders.hsts).',
      fix: 'Set it to 180d once the application is served over HTTPS only.',
    },
    contentSecurityPolicy === undefined && {
      level: 'advice',
      message:
        'There is no content security policy (http.securityHeaders.contentSecurityPolicy).',
      fix: "Use default-src 'none' for an API, or list what your pages load.",
    },
  ]);
}

function trafficFindings(settings: HttpSettings): DoctorFinding[] {
  const { publicUrl, rateLimits, requestTimeout, tls, trustProxy } = settings;
  const behindProxy =
    publicUrl?.startsWith('https:') === true && tls === undefined;
  return found([
    !('global' in rateLimits) && {
      level: 'advice',
      message:
        'One client can send any number of requests (http.rateLimits.global).',
      fix: 'Set a limit such as { limit: 600, window: 1m }, unless a proxy has one.',
    },
    behindProxy &&
      trustProxy === 0 && {
        level: 'advice',
        message:
          'http.publicUrl is https and the application speaks HTTP, so a proxy is in front, but http.trustProxy is 0. Every client then seems to have the address of the proxy, and they share one rate limit.',
        fix: 'Set http.trustProxy to the number of proxies.',
      },
    requestTimeout === 0 && {
      level: 'advice',
      message: 'Requests can run forever (http.requestTimeout).',
      fix: 'Set a time that fits the routes, such as 30s.',
    },
  ]);
}

function openRoutes(
  routes: readonly string[],
  authenticates: boolean,
): DoctorFinding[] {
  if (routes.length === 0) {
    return [];
  }
  const more = routes.length - SHOWN_ROUTES;
  const listed = [
    ...routes.slice(0, SHOWN_ROUTES),
    ...(more > 0 ? [`${more} more`] : []),
  ].join(', ');
  const [who, verb] =
    routes.length === 1
      ? ['One route', 'changes']
      : [`${routes.length} routes`, 'change'];
  return [
    {
      level: 'advice',
      message: `${who} ${verb} data without asking who is calling: ${listed}.`,
      fix: authenticates
        ? 'Add authenticated() or requireRoles(), unless they are meant for everyone, as for signing in, or the handler checks.'
        : 'The application has no provideAuth(), so it cannot tell callers apart.',
    },
  ];
}

function found(findings: readonly (DoctorFinding | false)[]): DoctorFinding[] {
  return findings.filter((finding) => finding !== false);
}
