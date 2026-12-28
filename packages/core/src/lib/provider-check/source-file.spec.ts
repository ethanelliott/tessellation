import { describe, expect, it } from 'vitest';

import { maskSource } from './mask-source.js';
import { SourceFile } from './source-file.js';

const CORE = `import { inject } from '@tessellation/core';\n`;

function injected(source: string): string[] {
  return new SourceFile(CORE + source).injected().map(({ name }) => name);
}

describe('maskSource', () => {
  it.each([
    ['a // inject(B)', 'a             '],
    ['a /* b\nc */ d', 'a     \n     d'],
    [`f('it\\'s', "x")`, `f('     ', " ")`],
    ['`a ${b(`c ${d} e`)} f` + g', '     b(     d    )     + g'],
    ['`${{ a: 1 }}` + b', '   { a: 1 }   + b'],
    [`x = /['"\`]/g; y`, 'x =         ; y'],
    ['x = /[/]\\//; y', 'x =        ; y'],
    ['a / b / c', 'a / b / c'],
    ['(a) / b; // c', '(a) / b;     '],
    ['`unfinished ${a', '              a'],
  ])('masks %j', (source, masked) => {
    expect(maskSource(source)).toBe(masked);
    expect(masked).toHaveLength(source.length);
  });
});

describe('what a file injects', () => {
  it('finds calls with one argument, with their lines', () => {
    const file = new SourceFile(
      `${CORE}const a = inject(A);\nconst b = inject<B>(\n  B,\n);`,
    );
    expect(file.injected()).toEqual([
      { name: 'A', line: 2 },
      { name: 'B', line: 3 },
    ]);
  });

  it('follows another name for inject()', () => {
    const file = new SourceFile(
      `import { inject as use } from '@tessellation/core'; use(A); inject(B);`,
    );
    expect(file.injected()).toEqual([{ name: 'A', line: 1 }]);
  });

  it('reads minified code', () => {
    const file = new SourceFile(
      'import{inject as H,Cache as C}from"@tessellation/core";import*as o from"./o.js";export{r as routes};export*from"./p.js";var r=()=>H(C);',
    );
    expect(file.injected()).toEqual([{ name: 'C', line: 1 }]);
    expect(file.loads).toEqual(['./o.js']);
    expect([...file.exports.keys()]).toEqual(['routes']);
    expect(file.spreads).toEqual(['./p.js']);
  });

  it('leaves out options, comments, strings, methods and other inject()s', () => {
    expect(
      injected(`
        inject(A, { optional: true });
        // inject(B)
        const text = 'inject(C)';
        thing.inject(D);
        inject(E.f);
      `),
    ).toEqual([]);
    expect(
      new SourceFile(
        `import { inject } from '@angular/core'; inject(A);`,
      ).injected(),
    ).toEqual([]);
  });

  it('looks inside template literals', () => {
    expect(injected('const page = `<p>${inject(A).name}</p>`;')).toEqual(['A']);
  });
});

describe('the imports and exports of a file', () => {
  it('reads value imports only', () => {
    const { imports, loads } = new SourceFile(`
      import a, { b, type C, d as e } from './one.js';
      import type { F } from './two.js';
      import type G from './three.js';
      import * as h from './four.js';
      import './five.js';
      import type from './six.js';
    `);
    expect(Object.fromEntries(imports)).toEqual({
      a: { from: './one.js', name: 'default' },
      b: { from: './one.js', name: 'b' },
      e: { from: './one.js', name: 'd' },
      type: { from: './six.js', name: 'default' },
    });
    expect(loads).toEqual(['./four.js', './five.js']);
  });

  it('reads what it exports and passes on', () => {
    const { exports, spreads } = new SourceFile(`
      import { z } from './z.js';
      export const a = 1;
      export abstract class B {}
      export async function c() {}
      export const { d, e: f, g = 1 } = thing;
      export { h as i } from './h.js';
      export { z, local as j };
      export * from './rest.js';
      export * as space from './space.js';
      export type { K } from './k.js';
      export interface L {}
      export default a;
    `);
    expect(Object.fromEntries(exports)).toEqual({
      a: undefined,
      B: undefined,
      c: undefined,
      d: undefined,
      f: undefined,
      g: undefined,
      i: { from: './h.js', name: 'h' },
      z: { from: './z.js', name: 'z' },
      j: undefined,
      space: { from: './space.js', name: '*' },
      default: undefined,
    });
    expect(spreads).toEqual(['./rest.js']);
  });

  it('finds where a value is used, but not its type, key or import', () => {
    const file = new SourceFile(`
      import { flags, sign } from './a.js';
      type F = typeof flags;
      const x: flags = { flags: 1, y: z.flags };
      flags.isOn('a');
      sign('b');
      list(flags, ...sign());
    `);
    const lines = (name: string): number[] =>
      file.mentions(name).map(({ line }) => line);
    expect(lines('flags')).toEqual([5, 7]);
    expect(lines('sign')).toEqual([6, 7]);
  });
});
