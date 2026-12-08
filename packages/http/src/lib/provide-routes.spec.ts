import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import { provideHttp, provideRoutes, routes } from '../index.js';
import { testClient } from '../testing.js';

describe('provideRoutes', () => {
  it('serves trees from every module, under the prefix', async () => {
    const projects = routes('/projects', (r) => [
      r.get('/', { handler: () => 'projects' }),
    ]);
    const users = routes('/users', (r) => [
      r.get('/', { handler: () => 'users' }),
    ]);
    await using app = await createTestApplication({
      providers: [
        provideRoutes(projects),
        provideHttp({ prefix: '/api' }),
        provideRoutes(users),
      ],
      config: { http: { transport: 'none' } },
    });
    const client = testClient(app);

    expect(await (await client.get('/api/projects')).text()).toBe('projects');
    expect(await (await client.get('/api/users')).text()).toBe('users');
  });
});
