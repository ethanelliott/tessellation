interface Area {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
}

type Point = readonly [x: number, y: number];

export const FLOATS_PER_VERTEX = 7;

const JITTER = 0.34;

export function trianglesOf({ width, height, cell }: Area): Float32Array {
  const columns = Math.ceil(width / cell) + 2;
  const rows = Math.ceil(height / cell) + 2;
  const vertices: number[] = [];
  for (let row = -1; row < rows - 1; row += 1) {
    for (let column = -1; column < columns - 1; column += 1) {
      vertices.push(...squareAt(column, row, cell));
    }
  }
  return new Float32Array(vertices);
}

function squareAt(column: number, row: number, cell: number): number[] {
  const topLeft = pointAt(column, row, cell);
  const topRight = pointAt(column + 1, row, cell);
  const bottomLeft = pointAt(column, row + 1, cell);
  const bottomRight = pointAt(column + 1, row + 1, cell);
  return noise(column, row, 3) < 0.5
    ? [
        ...triangle(topLeft, topRight, bottomLeft),
        ...triangle(topRight, bottomRight, bottomLeft),
      ]
    : [
        ...triangle(topLeft, topRight, bottomRight),
        ...triangle(topLeft, bottomRight, bottomLeft),
      ];
}

function triangle(a: Point, b: Point, c: Point): number[] {
  return [0, 1, 2].flatMap((corner) => [...a, ...b, ...c, corner]);
}

function pointAt(column: number, row: number, cell: number): Point {
  return [
    (column + (noise(column, row, 1) - 0.5) * 2 * JITTER) * cell,
    (row + (noise(column, row, 2) - 0.5) * 2 * JITTER) * cell,
  ];
}

function noise(column: number, row: number, salt: number): number {
  const value =
    Math.sin(column * 127.1 + row * 311.7 + salt * 74.7) * 43758.5453;
  return value - Math.floor(value);
}
