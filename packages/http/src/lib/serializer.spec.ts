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

  it.each([
    ['a date', z.date(), new Date(0)],
    ['a nullable date', z.date().nullable(), null],
    ['a coerced date', z.coerce.date(), new Date(0)],
    ['a transform', z.string().transform(Number), 4],
    ['a custom check', z.custom<string>(), 'x'],
    ['an absent bigint', z.bigint().optional(), undefined],
  ])('writes only declared properties beside %s', (_name, schema, value) => {
    const serialize = serializerFor(
      z.object({
        value: schema,
        owner: z.object({ name: z.string(), value: schema }),
      }),
    );
    expect(
      serialize({
        value,
        passwordHash: 'secret',
        owner: { name: 'Ada', value, token: 'secret' },
      }),
    ).toBe(JSON.stringify({ value, owner: { name: 'Ada', value } }));
  });

  it('tells the options of a union apart by their dates', () => {
    const serialize = serializerFor(
      z.array(
        z.union([
          z.object({ sentAt: z.date() }),
          z.object({ readAt: z.date() }),
        ]),
      ),
    );
    const at = new Date(0);
    expect(
      JSON.parse(
        serialize([
          { readAt: at, secret: 1 },
          { sentAt: at, secret: 1 },
        ]),
      ),
    ).toEqual([{ readAt: at.toISOString() }, { sentAt: at.toISOString() }]);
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

  describe('composed schemas', () => {
    const Cat = z.object({ kind: z.literal('cat'), name: z.string() });
    const Dog = z.object({
      kind: z.literal('dog'),
      breed: z.string(),
      owner: z.object({ id: z.number() }).optional(),
    });
    const cat = { kind: 'cat', name: 'Tom', secret: 1 };
    const dog = {
      kind: 'dog',
      breed: 'Lab',
      owner: { id: 1, secret: 1 },
      secret: 1,
      name: 'not declared for dogs',
    };
    const sentCat = { kind: 'cat', name: 'Tom' };
    const sentDog = { kind: 'dog', breed: 'Lab', owner: { id: 1 } };

    it.each<[string, z.ZodType, [value: unknown, sent: unknown]]>([
      ['a union', z.union([Cat, Dog]), [dog, sentDog]],
      [
        'a discriminated union',
        z.array(z.discriminatedUnion('kind', [Cat, Dog])),
        [
          [cat, dog],
          [sentCat, sentDog],
        ],
      ],
      ['a union with a primitive', z.union([z.string(), Cat]), [cat, sentCat]],
      [
        'a union with an array',
        z.union([z.array(Cat), Cat]),
        [[cat], [sentCat]],
      ],
      [
        'a described nullable',
        Cat.nullable().describe('A cat'),
        [cat, sentCat],
      ],
      ['a record', z.record(z.string(), Cat), [{ a: cat }, { a: sentCat }]],
      [
        'an object with typed extra properties',
        z.object({ first: Dog, n: z.number() }).catchall(Cat),
        [
          { first: dog, n: 1, other: cat },
          { first: sentDog, n: 1, other: sentCat },
        ],
      ],
      [
        'a loose object',
        z.looseObject({ pet: Cat }),
        [
          { pet: cat, extra: 1 },
          { pet: sentCat, extra: 1 },
        ],
      ],
      [
        'a tuple',
        z.tuple([z.string(), Cat]),
        [
          ['x', cat],
          ['x', sentCat],
        ],
      ],
      [
        'a tuple with a rest',
        z.tuple([z.string()], Cat),
        [
          ['x', cat, cat],
          ['x', sentCat, sentCat],
        ],
      ],
      [
        'an intersection',
        Cat.and(z.object({ age: z.number() })),
        [
          { ...cat, age: 3 },
          { ...sentCat, age: 3 },
        ],
      ],
      [
        'an intersection of named schemas',
        Cat.meta({ id: 'SerializerCat' }).and(z.object({ age: z.number() })),
        [
          { ...cat, age: 3 },
          { ...sentCat, age: 3 },
        ],
      ],
    ])(
      'writes only declared properties of %s',
      (_name, schema, [value, sent]) => {
        expect(JSON.parse(serializerFor(schema)(value))).toEqual(sent);
      },
    );

    it('keeps what any member a value matches declares', () => {
      const serialize = serializerFor(
        z.union([
          z.object({ id: z.number(), tag: z.object({ a: z.number() }) }),
          z.object({
            id: z.number(),
            name: z.string(),
            tag: z.object({ b: z.number() }),
          }),
        ]),
      );

      expect(
        JSON.parse(
          serialize({ id: 1, name: 'x', tag: { a: 1, b: 2, c: 3 }, secret: 1 }),
        ),
      ).toEqual({ id: 1, name: 'x', tag: { a: 1, b: 2 } });
    });

    it('writes only declared properties of a value that matches no member', () => {
      const serialize = serializerFor(z.union([Cat, Dog, z.array(Cat)]));

      expect(
        JSON.parse(serialize({ kind: 'cow', name: 'Bo', secret: 1 })),
      ).toEqual({ kind: 'cow', name: 'Bo' });
    });

    it('keeps everything a member that accepts anything matches', () => {
      const serialize = serializerFor(
        z.union([Cat, z.record(z.string(), z.unknown())]),
      );

      expect(JSON.parse(serialize(cat))).toEqual(cat);
    });

    it('writes dates and null as JSON.stringify does', () => {
      const serialize = serializerFor(
        z.union([Cat, z.iso.datetime(), z.null()]),
      );
      const date = new Date('2026-01-01T00:00:00.000Z');

      expect(serialize(date)).toBe('"2026-01-01T00:00:00.000Z"');
      expect(serialize(null)).toBe('null');
    });

    it('projects recursive unions', () => {
      type Tree = { leaf: string } | { children: Tree[] };
      const Tree: z.ZodType<Tree> = z
        .union([
          z.object({ leaf: z.string() }),
          z.object({
            get children() {
              return z.array(Tree);
            },
          }),
        ])
        .meta({ id: 'SerializerTree' });

      expect(
        JSON.parse(
          serializerFor(Tree)({
            children: [
              { leaf: 'a', secret: 1 },
              { children: [], secret: 1 },
            ],
            secret: 1,
          }),
        ),
      ).toEqual({ children: [{ leaf: 'a' }, { children: [] }] });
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
    ).not.toHaveProperty('type');
    expect(jsonSchemaOf(z.date(), 'output')).toMatchObject({
      type: 'string',
      format: 'date-time',
    });
  });
});
