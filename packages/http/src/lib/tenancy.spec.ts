import { currentTenant } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  provideHttp,
  provideRoutes,
  routes,
  subdomainOf,
  tenancy,
} from '../index.js';
import { testClient } from '../testing.js';

describe('tenancy()', () => {
  it('runs routes for the tenant of the host, or answers 404', async () => {
    const app = await createTestApplication({
      config: { http: { accessLog: true } },
      providers: [
        provideHttp(),
        provideRoutes(
          routes(
            '/tenant',
            {
              middleware: [
                tenancy(({ request }) => subdomainOf(request, 'example.com')),
              ],
            },
            (r) => [r.get('/', { handler: () => currentTenant() })],
          ),
        ),
      ],
    });
    onTestFinished(() => app.stop());
    const get = async (host: string): Promise<Response> =>
      testClient(app).get('/tenant', { headers: { host } });

    expect(await (await get('Acme.example.com:8080')).text()).toBe('acme');
    expect(app.logs).toContainEqual(
      expect.objectContaining({
        fields: expect.objectContaining({ tenant: 'acme' }) as unknown,
      }),
    );
    for (const host of ['example.com', 'acme.example.org', 'evilexample.com']) {
      const response = await get(host);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'unknown_tenant' });
    }
  });
});
