import { FLOATS_PER_VERTEX, trianglesOf } from '../mesh/triangles.ts';

interface Strip {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
  readonly index: number;
}

export interface Facet {
  readonly points: string;
  readonly blend: number;
}

const FLOATS_PER_TRIANGLE = FLOATS_PER_VERTEX * 3;
const SCATTER = 0.6;

export function facetsOf(strip: Strip): Facet[] {
  const start = strip.width * strip.index;
  const floats = trianglesOf({ ...strip, width: start + strip.width });
  return Array.from(
    { length: floats.length / FLOATS_PER_TRIANGLE },
    (_, index) => {
      const first = index * FLOATS_PER_TRIANGLE;
      return Array.from(floats.subarray(first, first + 6), (value, axis) =>
        Math.round(axis % 2 === 0 ? value - start : value),
      );
    },
  )
    .filter((corners) => isInside(corners, strip))
    .map((corners) => ({
      points: corners.join(' '),
      blend: Math.round(blendOf(corners, strip.height) * 100),
    }))
    .filter(({ blend }) => blend > 0);
}

function isInside(
  corners: readonly number[],
  { width, height }: Strip,
): boolean {
  const xs = corners.filter((_, index) => index % 2 === 0);
  const ys = corners.filter((_, index) => index % 2 === 1);
  return (
    Math.max(...xs) > 0 &&
    Math.min(...xs) < width &&
    Math.max(...ys) > 0 &&
    Math.min(...ys) < height
  );
}

function blendOf(corners: readonly number[], height: number): number {
  const ys = corners.filter((_, index) => index % 2 === 1);
  if (Math.min(...ys) <= 0) {
    return 0;
  }
  if (Math.max(...ys) >= height) {
    return 1;
  }
  const middle = ys.reduce((sum, y) => sum + y, 0) / ys.length / height;
  return Math.min(Math.max(middle + (noise(corners) - 0.5) * SCATTER, 0), 1);
}

function noise(corners: readonly number[]): number {
  const value =
    Math.sin(corners.reduce((sum, each) => sum * 1.7 + each, 0)) * 43758.5453;
  return value - Math.floor(value);
}
