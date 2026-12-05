import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { compileRoutes } from './compile.js';
import { buildOpenApi } from './openapi.js';
import { routes } from './routes.js';

const User = z.object({ id: z.uuid(), name: z.string() }).meta({ id: 'User' });

const tree = routes('/users', { tags: ['users'] }, (r) => [
  r.get('/', {
    summary: 'List users',
    query: z.object({
      page: z.coerce.number().int().default(1).describe('Page number'),
      search: z.string(),
    }),
    response: z.array(User),
    handler: () => [],
  }),
  r.post('/', {
    operationId: 'createUser',
    body: z.object({ name: z.string() }),
    response: { 201: User, 409: z.object({ reason: z.string() }) },
    handler: () => undefined,
  }),
  r.group('/:userId', { params: z.object({ userId: z.uuid() }) }, (r) => [
    r.get('/', { response: User, deprecated: true, handler: () => undefined }),
    r.get('/files/*path', { tags: ['files'], handler: () => undefined }),
  ]),
  r.get('/internal', { hidden: true, handler: () => undefined }),
]);

const doc = buildOpenApi(compileRoutes([tree], { prefix: '/api' }), {
  title: 'Test API',
  version: '2.0.0',
  description: 'For tests',
});

type Operation = Record<string, unknown> & {
  parameters?: Record<string, unknown>[];
  responses: Record<string, Record<string, unknown>>;
};
const op = (path: string, method: string) =>
  (doc.paths[path] as Record<string, Operation>)[method] as Operation;

describe('buildOpenApi', () => {
  it('describes the API and every visible route', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toEqual({
      title: 'Test API',
      version: '2.0.0',
      description: 'For tests',
    });
    expect(Object.keys(doc.paths)).toEqual([
      '/api/users',
      '/api/users/{userId}',
      '/api/users/{userId}/files/{path}',
    ]);
    expect(Object.keys(doc.paths['/api/users'] ?? {})).toEqual(['get', 'post']);
  });

  it('documents query parameters from the schema input', () => {
    expect(op('/api/users', 'get')).toMatchObject({
      summary: 'List users',
      tags: ['users'],
      parameters: [
        {
          name: 'page',
          in: 'query',
          required: false,
          description: 'Page number',
          schema: { type: 'integer', default: 1 },
        },
        {
          name: 'search',
          in: 'query',
          required: true,
          schema: { type: 'string' },
        },
      ],
    });
  });

  it('documents path parameters, typed where a schema is given', () => {
    expect(op('/api/users/{userId}/files/{path}', 'get').parameters).toEqual([
      {
        name: 'userId',
        in: 'path',
        required: true,
        schema: expect.objectContaining({ format: 'uuid' }),
      },
      { name: 'path', in: 'path', required: true, schema: { type: 'string' } },
    ]);
    expect(op('/api/users/{userId}/files/{path}', 'get')['tags']).toEqual([
      'users',
      'files',
    ]);
  });

  it('documents request bodies and responses per status', () => {
    const create = op('/api/users', 'post');

    expect(create['operationId']).toBe('createUser');
    expect(create['requestBody']).toEqual({
      required: true,
      content: {
        'application/json': {
          schema: expect.objectContaining({
            type: 'object',
            required: ['name'],
          }),
        },
      },
    });
    expect(Object.keys(create.responses)).toEqual([
      '201',
      '400',
      '409',
      'default',
    ]);
    expect(create.responses['201']).toMatchObject({ description: 'Created' });
  });

  it('adds a 400 problem response to routes that validate input', () => {
    expect(op('/api/users/{userId}', 'get').responses['400']).toEqual({
      description: 'The request is invalid.',
      content: {
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/ProblemDetails' },
        },
      },
    });
    expect(doc.components.schemas['ProblemDetails']).toBeDefined();
    expect(op('/api/users/{userId}', 'get')['deprecated']).toBe(true);
  });

  it('moves named schemas to components and fixes their references', () => {
    const json = JSON.stringify(doc);

    expect(doc.components.schemas['User']).toMatchObject({
      type: 'object',
      properties: { id: { format: 'uuid' }, name: { type: 'string' } },
    });
    expect(json).not.toContain('#/$defs/');
    expect(json).not.toContain('$schema');
  });

  it('shares identical named schemas and keeps different ones apart', () => {
    const Item = z.object({ id: z.string() }).meta({ id: 'Item' });
    const OtherItem = z.object({ code: z.number() }).meta({ id: 'Item' });
    const shared = buildOpenApi(
      compileRoutes([
        routes('/a', (r) => [
          r.get('/', { response: Item, handler: () => undefined }),
          r.get('/list', { response: z.array(Item), handler: () => undefined }),
          r.get('/other', { response: OtherItem, handler: () => undefined }),
        ]),
      ]),
      { title: 't', version: '1' },
    );

    expect(Object.keys(shared.components.schemas)).toEqual([
      'Item',
      'ProblemDetails',
      'Item_2',
    ]);
    expect(JSON.stringify(shared.paths['/a/list'])).toContain(
      '#/components/schemas/Item"',
    );
    expect(JSON.stringify(shared.paths['/a/other'])).toContain(
      '#/components/schemas/Item_2"',
    );
  });

  it('leaves out hidden routes', () => {
    expect(doc.paths['/api/users/internal']).toBeUndefined();
  });
});
