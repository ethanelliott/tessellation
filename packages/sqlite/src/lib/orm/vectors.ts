import type { DatabaseSync } from 'node:sqlite';

import type { SqlQuery, VectorDistance } from '@tessellation/orm';
import { type ColumnConfig, vectorSize } from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

const FUNCTIONS: Record<VectorDistance, string> = {
  cosine: 'tessellation_cosine_distance',
  dot: 'tessellation_dot_distance',
  euclidean: 'tessellation_euclidean_distance',
};

type Measure = (a: Float32Array, b: Float32Array) => number;

const MEASURES: Record<VectorDistance, Measure> = {
  cosine: (a, b) =>
    1 - dot(a, b) / (Math.sqrt(dot(a, a)) * Math.sqrt(dot(b, b))),
  dot: (a, b) => -dot(a, b),
  euclidean: (a, b) => {
    let sum = 0;
    for (const [index, value] of a.entries()) {
      sum += (value - b[index]) ** 2;
    }
    return Math.sqrt(sum);
  },
};

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    sum += a[index] * b[index];
  }
  return sum;
}

export function vectorBytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(Float32Array.from(values).buffer);
}

export function vectorOf(bytes: Uint8Array): Float32Array {
  return new Float32Array(bytes.slice().buffer);
}

export function distance(
  config: ColumnConfig,
  name: SqlQuery,
  to: unknown,
): SqlQuery {
  const measure = FUNCTIONS[vectorSize(config).distance];
  return sql`${sql.unsafe(measure)}(${name}, ${to})`;
}

function measured(measure: Measure): (a: unknown, b: unknown) => number | null {
  return (a, b) => {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
      return null;
    }
    const result = measure(vectorOf(a), vectorOf(b));
    return Number.isNaN(result) ? null : result;
  };
}

export function defineDistances(db: DatabaseSync): void {
  const options = { deterministic: true };
  db.function(FUNCTIONS.cosine, options, measured(MEASURES.cosine));
  db.function(FUNCTIONS.dot, options, measured(MEASURES.dot));
  db.function(FUNCTIONS.euclidean, options, measured(MEASURES.euclidean));
}
