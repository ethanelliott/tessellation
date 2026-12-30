import {
  type Application,
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  apiKeyAuth,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
} from '../index.js';

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function summary(
  http: Record<string, unknown>,
  providers: Provider[] = [],
): Promise<Record<string, unknown> | undefined> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ http: { transport: 'none', ...http } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      ...providers,
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return logs.find((record) => record.message === 'HTTP security settings')
    ?.fields;
}

describe('the security summary logged on start', () => {
  it('reports the defaults', async () => {
    expect(await summary({})).toEqual({
      cors: false,
      corsCredentials: false,
      corsOfRoutes: false,
      docs: false,
      auth: false,
      tls: false,
      trustProxy: 0,
      securityHeaders: true,
      hsts: false,
      csp: false,
      requestTimeout: '30s',
      bodyLimit: '1mb',
      rateLimit: false,
      exposeInternalErrors: false,
      errorStacks: false,
    });
  });

  it('reports what the config turns on', async () => {
    const fields = await summary(
      {
        cors: { origins: ['https://app.example.com'], credentials: true },
        docs: { enabled: false },
        trustProxy: 1,
        securityHeaders: {
          hsts: '180d',
          contentSecurityPolicy: "default-src 'self'",
        },
        requestTimeout: '1500ms',
        bodyLimit: '64kb',
        rateLimits: { global: { limit: 600 } },
        errors: { exposeInternal: true, stack: true },
      },
      [provideAuth(apiKeyAuth({ keys: { ada: 'key' } }))],
    );

    expect(fields).toEqual({
      cors: ['https://app.example.com'],
      corsCredentials: true,
      corsOfRoutes: false,
      docs: false,
      auth: ['apiKey'],
      tls: false,
      trustProxy: 1,
      securityHeaders: true,
      hsts: '180d',
      csp: true,
      requestTimeout: '1500ms',
      bodyLimit: '64kb',
      rateLimit: '600/1m',
      exposeInternalErrors: true,
      errorStacks: true,
    });
  });

  it('reports the cors of routes and groups', async () => {
    const ok = { handler: (): string => 'ok' };
    const tree = routes('/', (r) => [
      r.group('/oauth', { cors: { origins: ['*'] } }, (r) => [
        r.get('/keys', ok),
        r.post('/token', ok),
      ]),
      r.get('/account', { cors: false, ...ok }),
    ]);

    expect(await summary({}, [provideRoutes(tree)])).toMatchObject({
      cors: false,
      corsOfRoutes: [
        { name: 'cors of /oauth', origins: ['*'], corsCredentials: false },
        {
          name: 'cors of GET /account',
          origins: false,
          corsCredentials: false,
        },
      ],
    });
  });

  it('reports security headers as off when disabled', async () => {
    const fields = await summary({ securityHeaders: { enabled: false } });

    expect(fields).toMatchObject({ securityHeaders: false });
    expect(fields).not.toHaveProperty('hsts');
  });
});
