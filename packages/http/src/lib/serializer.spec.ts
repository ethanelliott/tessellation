import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { jsonSchemaOf } from './json-schema.js';
import {
  compileProjection,
  compileSerializer,
  type JsonSchema,
} from './serializer.js';

function serializerFor(schema: z.ZodType): (value: unknown) => string {
  return compileSerializer(jsonSchemaOf(schema, 'output') as JsonSchema);
}

describe('compileSerializer', () => {
  it('writes only declared properties, at any depth', () => {
    const serialize = serializerFor(
      z.object({
        id: z.string(),
        owner: z.object({ name: z.string() }),
        items: z.array(z.object({ sku: z.string() })),
        manager: z.object({ name: z.string() }).nullable(),
      }),
    );

    expect(
      JSON.parse(
        serialize({
          id: '1',
          passwordHash: 'secret',
          owner: { name: 'Ada', token: 'secret' },
          items: [{ sku: 'a', cost: 1 }],
          manager: { name: 'Bob', salary: 1 },
        }),
      ),
    ).toEqual({
      id: '1',
      owner: { name: 'Ada' },
      items: [{ sku: 'a' }],
      manager: { name: 'Bob' },
    });
    expect(
      JSON.parse(
        serialize({ id: '1', owner: { name: 'x' }, items: [], manager: null }),
      ),
    ).toEqual({
      id: '1',
      owner: { name: 'x' },
      items: [],
      manager: null,
    });
  });

  it('follows references to named schemas', () => {
    const User = z.object({ id: z.string() }).meta({ id: 'User' });
    const serialize = serializerFor(
      z.object({ owner: User, members: z.array(User) }).meta({ id: 'Team' }),
    );

    expect(
      JSON.parse(
        serialize({
          owner: { id: '1', secret: 'x' },
          members: [{ id: '2', secret: 'y' }],
          extra: 1,
        }),
      ),
    ).toEqual({ owner: { id: '1' }, members: [{ id: '2' }] });
  });

  it('projects recursive schemas', () => {
    interface Node {
      name: string;
      children: Node[];
    }
    const Node: z.ZodType<Node> = z
      .object({
        name: z.string(),
        get children() {
          return z.array(Node);
        },
      })
      .meta({ id: 'Node' });
    const serialize = serializerFor(Node);

    expect(
      JSON.parse(
        serialize({
          name: 'a',
          hidden: 1,
          children: [{ name: 'b', hidden: 2, children: [] }],
        }),
      ),
    ).toEqual({ name: 'a', children: [{ name: 'b', children: [] }] });
  });

  it('omits undefined optional properties like JSON.stringify', () => {
    const serialize = serializerFor(
      z.object({ a: z.string(), b: z.string().optional() }),
    );

    expect(serialize({ a: 'x' })).toBe('{"a":"x"}');
  });

  it('keeps open objects and records whole', () => {
    const serialize = serializerFor(
      z.object({
        meta: z.record(z.string(), z.number()),
        loose: z.looseObject({ a: z.number() }),
      }),
    );

    expect(
      JSON.parse(serialize({ meta: { x: 1, y: 2 }, loose: { a: 1, b: 2 } })),
    ).toEqual({
      meta: { x: 1, y: 2 },
      loose: { a: 1, b: 2 },
    });
  });

  it('passes through values that do not match the schema', () => {
    const serialize = serializerFor(
      z.object({ when: z.object({ x: z.number() }) }),
    );
    const date = new Date('2026-01-01T00:00:00.000Z');

    expect(serialize({ when: date })).toBe(
      '{"when":"2026-01-01T00:00:00.000Z"}',
    );
    expect(serialize('not an object')).toBe('"not an object"');
    expect(serialize([1])).toBe('[1]');
  });

  it('handles a __proto__ property without touching prototypes', () => {
    const project = compileProjection({
      type: 'object',
      properties: { ['__proto__']: { type: 'string' }, a: { type: 'string' } },
    });
    const input = JSON.parse('{"__proto__":"x","a":"y","b":"z"}') as unknown;

    const output = project?.(input) as Record<string, unknown>;

    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(JSON.stringify(output)).toBe('{"__proto__":"x","a":"y"}');
  });

  it('does not project schemas without declared properties', () => {
    expect(compileProjection({ type: 'string' })).toBeUndefined();
    expect(
      compileProjection({ type: 'array', items: { type: 'number' } }),
    ).toBeUndefined();
    expect(compileProjection(true)).toBeUndefined();
    expect(
      compileProjection({ anyOf: [{ type: 'string' }, { type: 'number' }] }),
    ).toBeUndefined();
  });

  it('uses JSON Schema from the Standard JSON Schema extension', () => {
    expect(
      jsonSchemaOf(z.object({ a: z.string().default('x') }), 'input'),
    ).toMatchObject({
      type: 'object',
      properties: { a: { type: 'string', default: 'x' } },
    });
    expect(
      jsonSchemaOf(z.string().transform(Number), 'output'),
    ).toBeUndefined();
  });
});
