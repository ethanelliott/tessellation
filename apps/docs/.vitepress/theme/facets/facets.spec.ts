import { describe, expect, it } from 'vitest';

import { facetsOf } from './facets.ts';

const STRIP = { width: 1440, height: 220, cell: 74, index: 1 };

function rowsOf(points: string): number[] {
  return points
    .split(' ')
    .map(Number)
    .filter((_, index) => index % 2 === 1);
}

describe('facetsOf', () => {
  it('leaves out what touches the top, so the strip joins the band above', () => {
    const tops = facetsOf(STRIP).map(({ points }) =>
      Math.min(...rowsOf(points)),
    );

    expect(Math.min(...tops)).toBeGreaterThan(0);
  });

  it('gives what touches the bottom the color of the band below', () => {
    const blends = facetsOf(STRIP)
      .filter(({ points }) => Math.max(...rowsOf(points)) >= STRIP.height)
      .map(({ blend }) => blend);

    expect(new Set(blends)).toEqual(new Set([100]));
  });

  it('differs from one strip to the next', () => {
    expect(facetsOf(STRIP)).not.toEqual(facetsOf({ ...STRIP, index: 2 }));
  });

  it('is the same on the server and in the browser', () => {
    expect(facetsOf(STRIP)).toEqual(facetsOf(STRIP));
  });
});
