export const TABLE = `
export const __LIST__ = table('__TABLE__', {
  id: id(),
__COLUMNS__});

export type __TYPE__ = Row<typeof __LIST__>;
`;

export const RESOURCE_ROUTES = `import { inject } from '@tessellation/core';
import { created, noContent, notFound, routes } from '@tessellation/http';
import { gt } from '@tessellation/orm';
import { Database } from '@tessellation/__DIALECT__';
import { z } from 'zod';

import { __LIST__ } from './schema.__EXTENSION__';

const __TYPE__ = z
  .object({
    id: z.number().int(),
__OUTPUT__  })
  .meta({ id: '__TYPE__' });

const New__TYPE__ = z.object({
__INPUT__});

const __TYPE__Changes = New__TYPE__
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Nothing to change.');

const Id = z.object({ id: z.coerce.number().int() });

const Page = z.object({
  after: z.coerce.number().int().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

function missing(id: number): Error {
  return notFound(\`No __LABEL__ \${id}.\`);
}

export const __ONE__Routes = routes('/__PATH__', { tags: ['__LIST_LABEL__'] }, (r) => [
  r.get('/', {
    summary: 'List __LIST_LABEL__',
    description: 'Pass the id of the last one as "after" for the next page.',
    query: Page,
    response: z.array(__TYPE__),
    handler: ({ query }) =>
      inject(Database)
        .from(__LIST__)
        .find({
          where: { id: gt(query.after) },
          orderBy: { id: 'asc' },
          limit: query.limit,
        }),
  }),
  r.post('/', {
    summary: 'Add __ARTICLE__ __LABEL__',
    body: New__TYPE__,
    response: { 201: __TYPE__ },
    handler: async ({ body }) =>
      created(await inject(Database).from(__LIST__).insert(body)),
  }),
  r.get('/:id', {
    summary: 'Get __ARTICLE__ __LABEL__',
    params: Id,
    response: __TYPE__,
    handler: async ({ params }) => {
      const found = await inject(Database)
        .from(__LIST__)
        .findOne({ where: { id: params.id } });
      if (found === undefined) {
        throw missing(params.id);
      }
      return found;
    },
  }),
  r.patch('/:id', {
    summary: 'Change __ARTICLE__ __LABEL__',
    params: Id,
    body: __TYPE__Changes,
    response: __TYPE__,
    handler: async ({ params, body }) => {
      const [changed] = await inject(Database)
        .from(__LIST__)
        .update({ id: params.id }, body);
      if (changed === undefined) {
        throw missing(params.id);
      }
      return changed;
    },
  }),
  r.delete('/:id', {
    summary: 'Delete __ARTICLE__ __LABEL__',
    params: Id,
    handler: async ({ params }) => {
      const deleted = await inject(Database)
        .from(__LIST__)
        .delete({ id: params.id });
      if (deleted === 0) {
        throw missing(params.id);
      }
      return noContent();
    },
  }),
]);
`;

export const RESOURCE_SPEC = `import { createTestApplication } from '@tessellation/core/testing';
import { readJson, testClient } from '@tessellation/http/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { appProviders } from './app.__EXTENSION__';

const sample = {
__SAMPLE__};
__SPEC_DATABASE__
describe__SPEC_SKIP__('__LIST_LABEL__', () => {
  it('adds, lists, changes and deletes __ARTICLE__ __LABEL__', async () => {
    await using app = await createTestApplication({
      providers: appProviders(),
      config: { __DIALECT__: database },
    });
    const client = testClient(app);
    const path = '__PREFIX__/__PATH__';

    const added = await client.post(path, sample);
    expect(added.status).toBe(201);
    const { id } = await readJson(added, z.object({ id: z.number() }));

    const one = \`\${path}/\${id}\`;
    const found = await client.get(one);
    expect(await readJson(found, z.unknown())).toEqual({ id, ...sample });
    const listed = await client.get(path, { query: { after: String(id - 1) } });
    expect(await readJson(listed, z.array(z.unknown()))).toContainEqual({
      id,
      ...sample,
    });

    expect((await client.patch(one, sample)).status).toBe(200);
    expect((await client.patch(one, {})).status).toBe(400);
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

import { appProviders } from './app.__EXTENSION__';
__SPEC_DATABASE__
describe__SPEC_SKIP__('__LIST_LABEL__', () => {
  it('lists __LIST_LABEL__', async () => {
    await using app = await createTestApplication({
      providers: appProviders(),__SPEC_CONFIG__
    });

    const response = await testClient(app).get('__PREFIX__/__PATH__');

    expect(await readJson(response, z.array(z.unknown()))).toEqual([]);
  });
});
`;
