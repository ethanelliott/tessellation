import type { StandardSchemaV1 } from '@tessellation/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { routes } from '../index.js';
import { compileRoutes } from './compile.js';

const Id = z.object({ id: z.string() });

const compiling =
  (
    params: StandardSchemaV1,
    { group, path = '/parts/:part' }: { group?: typeof Id; path?: string } = {},
  ) =>
  (): unknown =>
    compileRoutes([
      routes(
        '/things/:id',
        group === undefined ? {} : { params: group },
        (r) => [r.get(path, { params, handler: () => 'ok' })],
      ),
    ]);

describe('the params schema of a route', () => {
  it.each([
    ['another string', Id.extend({ part: z.string() })],
    ['a number', z.object({ id: z.coerce.number(), part: z.string() })],
    ['a default', z.object({ id: z.string().default('x'), part: z.string() })],
    ['a named schema', Id.extend({ part: z.string() }).meta({ id: 'PartOf' })],
  ])("may not repeat its group's parameter, as %s", (_, params) => {
    const message =
      '"/things/:id/parts/:part" declares the parameter "id", which belongs to the group it is in. Leave it out here';
    expect(compiling(params, { group: Id })).toThrow(message);
    expect(compiling(params)).toThrow(message);
  });

  it('may not have a parameter that no path has', () => {
    expect(compiling(z.object({ prt: z.string() }))).toThrow(
      '"/things/:id/parts/:part" declares the parameter "prt", which its own path "/parts/:part" does not have.',
    );
    expect(compiling(Id, { path: '/parts' })).toThrow(
      'its own path "/parts" has no parameters',
    );
  });

  it('may have what its own path has, and what a request can go without', () => {
    expect(
      compiling(z.object({ part: z.string() }), { group: Id }),
    ).not.toThrow();
    expect(
      compiling(z.object({ id: z.string().optional(), part: z.string() }), {
        group: Id,
      }),
    ).not.toThrow();
    expect(compiling(z.record(z.string(), z.string()))).not.toThrow();
    expect(
      compiling({
        '~standard': {
          version: 1,
          vendor: 'none',
          validate: (value) => ({ value }),
        },
      }),
    ).not.toThrow();
  });
});
