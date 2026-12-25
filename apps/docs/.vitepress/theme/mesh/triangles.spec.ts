import { describe, expect, it } from 'vitest';

import { FLOATS_PER_VERTEX, trianglesOf } from './triangles.ts';

const AREA = { width: 1000, height: 700, cell: 100 };

type Point = readonly [number, number];
type Triangle = readonly [Point, Point, Point];

function readTriangles(): Triangle[] {
  const floats = trianglesOf(AREA);
  const stride = FLOATS_PER_VERTEX * 3;
  return Array.from({ length: floats.length / stride }, (_, index) => {
    const [ax, ay, bx, by, cx, cy] = floats.slice(index * stride);
    return [
      [ax, ay],
      [bx, by],
      [cx, cy],
    ];
  });
}

function side([ax, ay]: Point, [bx, by]: Point, [x, y]: Point): number {
  return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
}

function contains([a, b, c]: Triangle, point: Point): boolean {
  const sides = [side(a, b, point), side(b, c, point), side(c, a, point)];
  return sides.every((value) => value > 0) || sides.every((value) => value < 0);
}

describe('trianglesOf', () => {
  it('covers the area and a margin to drift in, with no gap or overlap', () => {
    const triangles = readTriangles();

    for (let x = -30.5; x < AREA.width + 30; x += 37) {
      for (let y = -30.5; y < AREA.height + 30; y += 37) {
        const hits = triangles.filter((each) => contains(each, [x, y]));
        expect(hits, `at ${x}, ${y}`).toHaveLength(1);
      }
    }
  });

  it('gives each vertex its triangle and which corner it is', () => {
    const floats = trianglesOf(AREA);
    const vertices = [0, 1, 2].map((index) =>
      floats.slice(index * FLOATS_PER_VERTEX, (index + 1) * FLOATS_PER_VERTEX),
    );

    expect(vertices.map((vertex) => vertex[6])).toEqual([0, 1, 2]);
    expect(vertices[1].slice(0, 6)).toEqual(vertices[0].slice(0, 6));
  });

  it('is the same on every visit', () => {
    expect(trianglesOf(AREA)).toEqual(trianglesOf(AREA));
  });
});
