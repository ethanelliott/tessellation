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

import { apiKeyAuth, provideAuth, provideHttp } from '../index.js';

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
      docs: '/docs',
      auth: false,
      trustProxy: 0,
      securityHeaders: true,
      hsts: false,
      csp: false,
      requestTimeout: false,
      bodyLimit: '1mb',
      rateLimit: false,
      exposeInternalErrors: false,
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
        errors: { exposeInternal: true },
      },
      [provideAuth(apiKeyAuth({ keys: { ada: 'key' } }))],
    );

    expect(fields).toEqual({
      cors: ['https://app.example.com'],
      corsCredentials: true,
      docs: false,
      auth: ['apiKey'],
      trustProxy: 1,
      securityHeaders: true,
      hsts: '180d',
      csp: true,
      requestTimeout: '1500ms',
      bodyLimit: '64kb',
      rateLimit: '600/1m',
      exposeInternalErrors: true,
    });
  });

  it('reports security headers as off when disabled', async () => {
    const fields = await summary({ securityHeaders: { enabled: false } });

    expect(fields).toMatchObject({ securityHeaders: false });
    expect(fields).not.toHaveProperty('hsts');
  });
});
