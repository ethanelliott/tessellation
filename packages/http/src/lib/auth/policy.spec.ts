import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, expectTypeOf, it, onTestFinished } from 'vitest';

import {
  apiKeyAuth,
  definePolicy,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
} from '../../index.js';
import { type TestClient, testClient } from '../../testing.js';

interface Project {
  readonly ownerId: string;
  readonly public: boolean;
}

const mine: Project = { ownerId: 'ada', public: false };
const open: Project = { ownerId: 'ada', public: true };

const policy = definePolicy(
  {
    create: (who) => who !== undefined,
    read: (who, project: Project) =>
      project.public || project.ownerId === who?.id,
    rename: async (who, project: Project) =>
      Promise.resolve(project.ownerId === who?.id),
  },
  { visible: 'read' },
);
const plain = definePolicy({
  close: (who, project: Project) => project.ownerId === who?.id,
});

async function serving(): Promise<TestClient> {
  const app = await createTestApplication({
    providers: [
      provideAuth(apiKeyAuth({ keys: { ada: 'ada-key', bob: 'bob-key' } })),
      provideRoutes(
        routes('/', (r) => [
          r.get('/mine', { handler: () => policy.check('read', mine) }),
          r.post('/mine', { handler: () => policy.check('rename', mine) }),
          r.post('/open', { handler: () => policy.check('rename', open) }),
          r.post('/', { handler: () => policy.check('create') }),
          r.post('/close', { handler: () => plain.check('close', mine) }),
          r.get('/can', { handler: () => policy.actions(open) }),
          r.get('/could', {
            handler: async () => ({
              rename: await policy.allows('rename', mine),
            }),
          }),
        ]),
      ),
      provideHttp(),
    ],
  });
  onTestFinished(() => app.stop());
  return testClient(app);
}

const as = (user: string): { headers: Record<string, string> } => ({
  headers: { 'x-api-key': `${user}-key` },
});

describe('definePolicy()', () => {
  it('lets through who may do it', async () => {
    const client = await serving();
    expect((await client.get('/mine', as('ada'))).status).toBe(204);
    expect((await client.post('/mine', undefined, as('ada'))).status).toBe(204);
    expect((await client.post('/', undefined, as('bob'))).status).toBe(204);
  });

  it('answers 401 without credentials, then 404 or 403', async () => {
    const client = await serving();
    expect((await client.get('/mine')).status).toBe(401);
    expect((await client.get('/mine', as('bob'))).status).toBe(404);
    expect((await client.post('/mine', undefined, as('bob'))).status).toBe(404);
    const refused = await client.post('/open', undefined, as('bob'));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: 'not_allowed',
      detail: 'You are not allowed to do this: rename.',
    });
    expect((await client.post('/close', undefined, as('bob'))).status).toBe(
      403,
    );
  });

  it('tells what someone may do', async () => {
    const client = await serving();
    expect(await (await client.get('/can', as('ada'))).json()).toEqual({
      create: true,
      read: true,
      rename: true,
    });
    expect(await (await client.get('/can')).json()).toEqual({
      create: false,
      read: true,
      rename: false,
    });
    expect(await (await client.get('/could', as('bob'))).json()).toEqual({
      rename: false,
    });
  });

  it('types each action by its rule', () => {
    const checks = [
      () => policy.check('create'),
      () => policy.check('read', mine),
      // @ts-expect-error the rule needs a project
      () => policy.check('read'),
      // @ts-expect-error no such rule
      () => policy.check('destroy', mine),
    ];
    expect(checks).toHaveLength(4);
    expectTypeOf(policy.actions(open)).resolves.toEqualTypeOf<
      Record<'create' | 'read' | 'rename', boolean>
    >();
    expect(policy.rules.create(undefined)).toBe(false);
  });
});
