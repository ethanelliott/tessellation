import type { SchemaChange, SqlQuery, VectorDistance } from '@tessellation/orm';
import {
  type ColumnConfig,
  type ColumnSchema,
  vectorSize,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

const OPERATORS: Record<VectorDistance, string> = {
  cosine: '<=>',
  dot: '<#>',
  euclidean: '<->',
};

const OPERATOR_CLASSES: Record<VectorDistance, string> = {
  cosine: 'vector_cosine_ops',
  dot: 'vector_ip_ops',
  euclidean: 'vector_l2_ops',
};

const MOST_INDEXED = 2000;

export function distance(
  config: ColumnConfig,
  name: SqlQuery,
  to: unknown,
): SqlQuery {
  const operator = OPERATORS[vectorSize(config).distance];
  return sql`${name} ${sql.unsafe(operator)} ${to}`;
}

export function vectorIndex(config: ColumnConfig): {
  method: string;
  operators: string;
} {
  const size = vectorSize(config);
  if (size.dimensions > MOST_INDEXED) {
    throw new RangeError(
      `PostgreSQL indexes vectors of up to ${MOST_INDEXED} numbers, not ${size.dimensions}.`,
    );
  }
  return { method: 'hnsw', operators: OPERATOR_CLASSES[size.distance] };
}

export function addsVectors(change: SchemaChange): boolean {
  switch (change.kind) {
    case 'createTable':
      return change.table.columns.some(isVector);
    case 'addColumn':
      return isVector(change.column);
    case 'alterColumn':
      return isVector(change.to);
    default:
      return false;
  }
}

function isVector(definition: ColumnSchema): boolean {
  return definition.type.startsWith('vector(');
}
