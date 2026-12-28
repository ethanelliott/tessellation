export const TABLE = `
export const __LIST__ = table('__TABLE__', {
  id: id(),
__COLUMNS__});

export type __TYPE__ = Row<typeof __LIST__>;
`;

export const RESOURCE_ROUTES = `import { inject } from '@tessellation/core';
import { routes } from '@tessellation/http';
import {
  insertSchema,
  paramsSchema,
  rowSchema,
  updateSchema,
} from '@tessellation/orm/zod';
import { Database } from '@tessellation/__DIALECT__';
import { z } from 'zod';

import { __LIST__ } from './schema.__EXTENSION__';

const __TYPE__ = rowSchema(__LIST__, ['id', __COLUMNS__]).meta({ id: '__TYPE__' });
const New__TYPE__ = insertSchema(__LIST__, [__COLUMNS__]);
const __TYPE__Changes = updateSchema(__LIST__, [__COLUMNS__]);
const __TYPE__Id = paramsSchema(__LIST__, ['id']);

const Page = z.object({
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const __ONE__Routes = routes('/__PATH__', { tags: ['__LIST_LABEL__'] }, (r) => [
  r.get('/', {
    summary: 'List __LIST_LABEL__',
    description: 'Pass "next" as "after" for the next page.',
    query: Page,
    response: z.object({ items: z.array(__TYPE__), next: z.string().optional() }),
    handler: ({ query }) => inject(Database).from(__LIST__).page(query),
  }),
  r.post('/', {
    summary: 'Add __ARTICLE__ __LABEL__',
    body: New__TYPE__,
    response: { 201: __TYPE__ },
    handler: ({ body }) => inject(Database).from(__LIST__).insert(body),
  }),
  r.get('/:id', {
    summary: 'Get __ARTICLE__ __LABEL__',
    params: __TYPE__Id,
    response: __TYPE__,
    handler: ({ params }) => inject(Database).from(__LIST__).get(params),
  }),
  r.patch('/:id', {
    summary: 'Change __ARTICLE__ __LABEL__',
    params: __TYPE__Id,
    body: __TYPE__Changes,
    response: __TYPE__,
    handler: ({ params, body }) =>
      inject(Database).from(__LIST__).updateOne(params, body),
  }),
  r.delete('/:id', {
    summary: 'Delete __ARTICLE__ __LABEL__',
    params: __TYPE__Id,
    handler: ({ params }) => inject(Database).from(__LIST__).deleteOne(params),
  }),
]);
`;

export const RESOURCE_SPEC = `import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { app } from './app.__EXTENSION__';

const sample = {
__SAMPLE__};
__SPEC_DATABASE__
describe__SPEC_SKIP__('__LIST_LABEL__', () => {
  it('adds, lists, changes and deletes __ARTICLE__ __LABEL__', async () => {
    await using running = await createTestApplication({
      ...app,
      config: { __DIALECT__: database },
    });
    const client = testClient(running);
    const path = '__PREFIX__/__PATH__';

    const added = await client.post(path, sample);
    expect(added.status).toBe(201);
    const { id } = await readJson(added, z.object({ id: z.number() }));

    const one = \`\${path}/\${id}\`;
    const found = await client.get(one);
    expect(await readJson(found, z.unknown())).toEqual({ id, ...sample });
    const listed = await client.get(path, { query: { limit: 100 } });
    const { items } = await readJson(
      listed,
      z.object({ items: z.array(z.unknown()) }),
    );
    expect(items).toContainEqual({ id, ...sample });

    expect((await client.patch(one, sample)).status).toBe(200);
    expect((await client.patch(one, {})).status).toBe(200);
    expect((await client.delete(one)).status).toBe(204);
    expect((await client.get(one)).status).toBe(404);
  });
});
`;

export const PLAIN_ROUTES = `import { routes } from '@tessellation/http';
import { z } from 'zod';

const __TYPE__ = z.object({ id: z.string() }).meta({ id: '__TYPE__' });

export const __ONE__Routes = routes('/__PATH__', { tags: ['__LIST_LABEL__'] }, (r) => [
  r.get('/', {
    summary: 'List __LIST_LABEL__',
    response: z.array(__TYPE__),
    handler: () => [],
  }),
]);
`;

export const PLAIN_SPEC = `import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { app } from './app.__EXTENSION__';
__SPEC_DATABASE__
describe__SPEC_SKIP__('__LIST_LABEL__', () => {
  it('lists __LIST_LABEL__', async () => {
    await using running = await createTestApplication({
      ...app,__SPEC_CONFIG__
    });

    const response = await testClient(running).get('__PREFIX__/__PATH__');

    expect(await readJson(response, z.array(z.unknown()))).toEqual([]);
  });
});
`;
