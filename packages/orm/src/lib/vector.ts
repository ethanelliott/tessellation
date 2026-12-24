import type { ColumnConfig } from './columns.js';

/**
 * How far apart two vectors are. `cosine` compares their direction, which is
 * what most embedding models are made for; `euclidean` is the straight line
 * between them; `dot` is their dot product, negated so that nearer is lower.
 */
export type VectorDistance = 'cosine' | 'dot' | 'euclidean';

export interface VectorSize {
  readonly dimensions: number;
  readonly distance: VectorDistance;
}

/** A vector column's size and distance. */
export function vectorSize(config: ColumnConfig): VectorSize {
  if (config.vector === undefined) {
    throw new TypeError(`A ${config.kind} column holds no vectors.`);
  }
  return config.vector;
}

/** A value for a vector column, checked to be as many finite numbers as it holds. */
export function vectorValue(
  config: ColumnConfig,
  value: unknown,
): readonly number[] {
  const { dimensions } = vectorSize(config);
  if (!Array.isArray(value) || value.length !== dimensions) {
    const given = Array.isArray(value) ? value.length : typeof value;
    throw new TypeError(
      `The column holds vectors of ${dimensions} numbers, not ${given}.`,
    );
  }
  return value.map((item: unknown) => {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new TypeError('A vector holds only finite numbers.');
    }
    return item;
  });
}
