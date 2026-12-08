import { inject } from '@tessellation/core';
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
      config: { http: { trustProxy: 1 } },
    });

    const response = await testClient(app).get('/whoami', {
      headers: { 'x-request-id': 'req-1', 'x-forwarded-for': '203.0.113.9' },
    });

    expect(await response.json()).toEqual({ id: 'req-1', ip: '203.0.113.9' });
    expect(
      Object.getOwnPropertyDescriptor(HttpRequest.prototype, 'id'),
    ).not.toHaveProperty('set', expect.any(Function));
  });

  it('cannot be injected outside a request', async () => {
    class CurrentUser {
      readonly id = inject(HttpRequest).header('authorization');
    }
    const tree = routes('/', { providers: [CurrentUser] }, (r) => [
      r.get('/me', { handler: () => ({ id: inject(CurrentUser).id }) }),
    ]);
    await using app = await createTestApplication({
      providers: [provideRoutes(tree), provideHttp()],
    });

    const outside = 'HttpRequest can only be injected while handling a request';
    expect(() => app.get(HttpRequest)).toThrow(outside);
    expect(() => app.get(CurrentUser)).toThrow(outside);
    const response = await testClient(app).get('/me', {
      headers: { authorization: 'ada' },
    });
    expect(await response.json()).toEqual({ id: 'ada' });
  });
});
