import type { ColumnConfig } from '@tessellation/orm/dialect';

import type { ValueKind } from '../binds.js';

const KINDS: Record<ColumnConfig['kind'], ValueKind> = {
  id: 'number',
  integer: 'number',
  bigint: 'digits',
  real: 'real',
  text: 'text',
  uuid: 'text',
  boolean: 'boolean',
  timestamp: 'timestamp',
  date: 'date',
  json: 'json',
  bytes: 'bytes',
  decimal: 'digits',
  array: 'json',
  vector: 'vector',
};

export function isLong({ kind, long, encryptedFor }: ColumnConfig): boolean {
  return kind === 'text' && (long === true || encryptedFor !== undefined);
}

export function valueKind(column: ColumnConfig): ValueKind {
  return isLong(column) ? 'longText' : KINDS[column.kind];
}
