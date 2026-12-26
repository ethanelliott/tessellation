import { describe, expect, it } from 'vitest';

import { tracesOf } from './trace.mts';

const CODE = `import { notes } from './notes.ts';
const all = table('notes', notes);`;

describe('tracesOf', () => {
  it('finds each use of a name, and not the strings that contain it', () => {
    const uses = tracesOf(CODE, 'trace=notes').map(({ start, end }) =>
      CODE.slice(start - 2, end + 1),
    );

    expect(uses).toEqual(['{ notes ', ', notes)']);
  });

  it('numbers the names in the order they are given', () => {
    const classes = tracesOf(CODE, 'trace=all,table').map(
      ({ properties }) => properties.class,
    );

    expect(classes).toEqual(['trace trace-1', 'trace trace-2']);
  });

  it('marks nothing in code that does not ask for it', () => {
    expect(tracesOf(CODE, '')).toEqual([]);
  });
});
