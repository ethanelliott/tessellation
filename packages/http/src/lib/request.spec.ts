import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import { HttpRequest, provideHttp, provideRoutes, routes } from '../index.js';
import { testClient } from '../testing.js';

describe('HttpRequest', () => {
  it('exposes its id and client address read-only', async () => {
    const tree = routes('/', (r) => [
      r.get('/whoami', {
        handler: ({ request }) => ({ id: request.id, ip: request.clientIp }),
      }),
    ]);
    await using app = await createTestApplication({
      providers: [provideRoutes(tree), provideHttp()],
      config: { http: { transport: 'none', trustProxy: 1 } },
    });

    const response = await testClient(app).get('/whoami', {
      headers: { 'x-request-id': 'req-1', 'x-forwarded-for': '203.0.113.9' },
    });

    expect(await response.json()).toEqual({ id: 'req-1', ip: '203.0.113.9' });
    expect(
      Object.getOwnPropertyDescriptor(HttpRequest.prototype, 'id'),
    ).not.toHaveProperty('set', expect.any(Function));
  });
});
