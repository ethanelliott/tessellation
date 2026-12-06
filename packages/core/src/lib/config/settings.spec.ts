import { describe, expect, it } from 'vitest';

import { settings } from '../../index.js';

interface Outcome {
  value?: unknown;
  issues?: { message: string; path?: unknown[] }[];
}

function validate(
  schema: ReturnType<typeof settings.schema>,
  value: unknown,
): Outcome {
  return schema['~standard'].validate(value) as Outcome;
}

describe('settings', () => {
  const schema = settings.schema({
    tags: settings.list(settings.string()),
    ports: settings.list(settings.integer(1, 65_535)),
    limit: settings.size(),
    enabled: settings.boolean(),
    nested: settings.nested({ timeout: settings.duration() }),
  });

  it('parses lists from arrays and comma-separated text', () => {
    expect(
      validate(schema, { tags: ['a', 'b'], ports: '80, 443,' }).value,
    ).toEqual({
      tags: ['a', 'b'],
      ports: [80, 443],
    });
    expect(validate(schema, { tags: '' }).value).toEqual({ tags: [] });
  });

  it('parses sizes, booleans and nested settings', () => {
    expect(
      validate(schema, {
        limit: '1.5kb',
        enabled: 'false',
        nested: { timeout: '2s' },
      }).value,
    ).toEqual({ limit: 1536, enabled: false, nested: { timeout: 2000 } });
    expect(validate(schema, { limit: 10, enabled: true }).value).toEqual({
      limit: 10,
      enabled: true,
    });
  });

  it('reports problems with their full path', () => {
    expect(
      validate(schema, {
        ports: [80, 'x'],
        limit: '1tb',
        enabled: 'yes',
        nested: { timeout: 'soon', other: 1 },
      }).issues,
    ).toEqual([
      { message: 'Expected an integer from 1 to 65535.', path: ['ports', 1] },
      {
        message: 'Expected a size such as 1024, "64kb" or "1mb".',
        path: ['limit'],
      },
      { message: 'Expected true or false.', path: ['enabled'] },
      {
        message: 'Expected a duration such as 5000, "500ms", "5s" or "1m".',
        path: ['nested', 'timeout'],
      },
      { message: 'Unknown key.', path: ['nested', 'other'] },
    ]);
    expect(validate(schema, { tags: 5 }).issues?.[0]?.message).toBe(
      'Expected a list, or comma-separated text.',
    );
  });

  it('rejects keys named like Object.prototype members', () => {
    expect(validate(schema, { toString: 'x' }).issues).toEqual([
      { message: 'Unknown key.', path: ['toString'] },
    ]);
  });
});
