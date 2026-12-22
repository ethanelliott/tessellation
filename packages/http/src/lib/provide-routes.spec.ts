import { runInInjectionContext } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import {
  created,
  provideHttp,
  provideRoutes,
  routes,
  urlFor,
} from '../index.js';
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
    });
    const client = testClient(app);

    expect(await (await client.get('/api/projects')).text()).toBe('projects');
    expect(await (await client.get('/api/users')).text()).toBe('users');
  });
});

describe('urlFor', () => {
  const projects = routes('/projects', (r) => [
    r.get('/:projectId', {
      name: 'project',
      handler: ({ params }) => params.projectId,
    }),
    r.get('/files/*path', { name: 'file', handler: () => null }),
    r.post('/', {
      handler: () =>
        created({ id: 'p 1' }, urlFor('project', { projectId: 'p 1' })),
    }),
  ]);

  it('builds a named route URL, with the prefix and encoded params', async () => {
    await using app = await createTestApplication({
      providers: [provideRoutes(projects), provideHttp({ prefix: '/api' })],
    });

    const response = await testClient(app).post('/api/projects', {
      json: {},
    });

    expect(response.headers.get('location')).toBe('/api/projects/p%201');
    expect(
      runInInjectionContext(app.injector, () =>
        urlFor('file', { path: 'a b/c.txt' }, { v: 2 }),
      ),
    ).toBe('/api/projects/files/a%20b/c.txt?v=2');
  });

  it('names a missing route or parameter', async () => {
    await using app = await createTestApplication({
      providers: [provideRoutes(projects), provideHttp()],
    });
    const build = (name: string): string =>
      runInInjectionContext(app.injector, () => urlFor(name));

    expect(() => build('nope')).toThrow('No route is named "nope".');
    expect(() => build('project')).toThrow(
      'The URL for "project" (/projects/:projectId) needs the "projectId" parameter.',
    );
  });

  it('refuses parameters that would address another path', async () => {
    await using app = await createTestApplication({
      providers: [provideRoutes(projects), provideHttp()],
    });
    const build = (name: string, params: Record<string, string>): string =>
      runInInjectionContext(app.injector, () => urlFor(name, params));

    expect(() => build('project', { projectId: '..' })).toThrow(
      'would address another path',
    );
    expect(() => build('project', { projectId: '' })).toThrow(
      'would address another path',
    );
    expect(() => build('file', { path: 'a/../b' })).toThrow(
      'would address another path',
    );
  });

  it('refuses one name on two paths', async () => {
    const clash = routes('/', (r) => [
      r.get('/a', { name: 'same', handler: () => null }),
      r.get('/b', { name: 'same', handler: () => null }),
    ]);

    await expect(
      createTestApplication({
        providers: [provideRoutes(clash), provideHttp()],
      }),
    ).rejects.toThrow('Two routes are named "same": /a and /b.');
  });
});

describe('trees placed in trees', () => {
  const tasks = routes('/tasks', { parentParams: ['projectId'] }, (r) => [
    r.get('/', { handler: ({ params }) => `tasks of ${params.projectId}` }),
  ]);

  it('get the params of the group they are placed in', async () => {
    const projects = routes('/projects/:projectId', () => [tasks]);
    await using app = await createTestApplication({
      providers: [provideRoutes(projects), provideHttp()],
    });

    const response = await testClient(app).get('/projects/p1/tasks');

    expect(await response.text()).toBe('tasks of p1');
  });

  it('refuse to start where a parent param is missing', async () => {
    await expect(
      createTestApplication({
        // @ts-expect-error tasks needs projectId, which the root does not have
        providers: [provideRoutes(tasks), provideHttp()],
      }),
    ).rejects.toThrow(
      'Routes "/tasks" need the parameter "projectId" from the group they are placed in, but "/" does not have it.',
    );
  });
});
