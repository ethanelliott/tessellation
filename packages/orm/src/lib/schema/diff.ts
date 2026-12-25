import type {
  CheckSchema,
  ColumnSchema,
  DatabaseSchema,
  ForeignKeySchema,
  IndexSchema,
  TableSchema,
} from './schema.js';

/** One difference between the database and the definitions. */
export type SchemaChange =
  | { readonly kind: 'createTable'; readonly table: TableSchema }
  | { readonly kind: 'dropTable'; readonly table: TableSchema }
  | {
      readonly kind: 'addColumn';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly column: ColumnSchema;
    }
  | {
      readonly kind: 'dropColumn';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly column: ColumnSchema;
    }
  | {
      readonly kind: 'alterColumn';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly from: ColumnSchema;
      readonly to: ColumnSchema;
    }
  | {
      readonly kind: 'setPrimaryKey';
      readonly table: TableSchema;
      readonly current: TableSchema;
    }
  | {
      readonly kind: 'createIndex' | 'dropIndex';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly index: IndexSchema;
    }
  | {
      readonly kind: 'addForeignKey' | 'dropForeignKey';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly foreignKey: ForeignKeySchema;
    }
  | {
      readonly kind: 'addCheck' | 'dropCheck';
      readonly table: TableSchema;
      readonly current: TableSchema;
      readonly check: CheckSchema;
    };

const ORDER: readonly SchemaChange['kind'][] = [
  'dropForeignKey',
  'dropCheck',
  'dropIndex',
  'createTable',
  'addColumn',
  'alterColumn',
  'setPrimaryKey',
  'dropColumn',
  'addCheck',
  'createIndex',
  'addForeignKey',
  'dropTable',
];

/**
 * What it takes to bring `current` to `desired`, for the tables `desired`
 * names. Tables only `current` has are left alone, unless `drop` names them.
 */
export function diffSchema(
  current: DatabaseSchema,
  desired: DatabaseSchema,
  drop: readonly string[] = [],
): SchemaChange[] {
  const existing = new Map(current.tables.map((table) => [table.name, table]));
  const changes: SchemaChange[] = desired.tables.flatMap((table) => {
    const found = existing.get(table.name);
    return found === undefined
      ? [{ kind: 'createTable' as const, table }]
      : diffTable(found, table);
  });
  for (const name of drop) {
    const table = existing.get(name);
    if (table !== undefined) {
      changes.push({ kind: 'dropTable', table });
    }
  }
  return changes.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

function diffTable(current: TableSchema, table: TableSchema): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const before = new Map(
    current.columns.map((column) => [column.name, column]),
  );
  const after = new Set(table.columns.map((column) => column.name));
  for (const column of table.columns) {
    const from = before.get(column.name);
    if (from === undefined) {
      changes.push({ kind: 'addColumn', table, current, column });
    } else if (!sameColumn(from, column)) {
      changes.push({ kind: 'alterColumn', table, current, from, to: column });
    }
  }
  for (const column of current.columns) {
    if (!after.has(column.name)) {
      changes.push({ kind: 'dropColumn', table, current, column });
    }
  }
  if (!sameList(current.primaryKey, table.primaryKey)) {
    changes.push({ kind: 'setPrimaryKey', table, current });
  }
  for (const index of missing(table.indexes, current.indexes, sameIndex)) {
    changes.push({ kind: 'createIndex', table, current, index });
  }
  for (const index of missing(current.indexes, table.indexes, sameIndex)) {
    changes.push({ kind: 'dropIndex', table, current, index });
  }
  for (const foreignKey of missing(
    table.foreignKeys,
    current.foreignKeys,
    sameForeignKey,
  )) {
    changes.push({ kind: 'addForeignKey', table, current, foreignKey });
  }
  for (const foreignKey of missing(
    current.foreignKeys,
    table.foreignKeys,
    sameForeignKey,
  )) {
    changes.push({ kind: 'dropForeignKey', table, current, foreignKey });
  }
  for (const check of missing(table.checks, current.checks, sameName)) {
    changes.push({ kind: 'addCheck', table, current, check });
  }
  for (const check of missing(current.checks, table.checks, sameName)) {
    changes.push({ kind: 'dropCheck', table, current, check });
  }
  return changes;
}

function missing<T>(
  wanted: readonly T[],
  present: readonly T[],
  same: (a: T, b: T) => boolean,
): T[] {
  return wanted.filter((item) => !present.some((other) => same(item, other)));
}

function sameColumn(a: ColumnSchema, b: ColumnSchema): boolean {
  return (
    a.type === b.type &&
    a.nullable === b.nullable &&
    a.default === b.default &&
    a.identity === b.identity &&
    a.generated?.hash === b.generated?.hash
  );
}

function sameIndex(a: IndexSchema, b: IndexSchema): boolean {
  if (a.expression !== undefined || b.expression !== undefined) {
    return a.name === b.name;
  }
  return (
    a.unique === b.unique &&
    a.method === b.method &&
    a.operators === b.operators &&
    sameList(a.columns, b.columns) &&
    sameList(a.descending, b.descending) &&
    samePredicate(a, b)
  );
}

function samePredicate(a: IndexSchema, b: IndexSchema): boolean {
  if (a.predicate === undefined || b.predicate === undefined) {
    return a.predicate === b.predicate;
  }
  return a.name === b.name;
}

function sameForeignKey(a: ForeignKeySchema, b: ForeignKeySchema): boolean {
  return (
    a.table === b.table &&
    a.onDelete === b.onDelete &&
    sameList(a.columns, b.columns) &&
    sameList(a.references, b.references)
  );
}

function sameName(a: CheckSchema, b: CheckSchema): boolean {
  return a.name === b.name;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** One line saying what a change is. */
export function describeChange(change: SchemaChange): string {
  const table = change.table.name;
  switch (change.kind) {
    case 'createTable':
      return `table ${table} is defined but not in the database`;
    case 'dropTable':
      return `table ${table} is in the database but not defined`;
    case 'addColumn':
      return `${table}.${change.column.name} is defined but not in the database`;
    case 'dropColumn':
      return `${table}.${change.column.name} is in the database but not defined`;
    case 'alterColumn':
      return `${table}.${change.to.name} is ${describeColumn(change.from)} in the database but defined as ${describeColumn(change.to)}`;
    case 'setPrimaryKey':
      return `${table} has primary key (${change.current.primaryKey.join(', ')}) in the database but (${change.table.primaryKey.join(', ')}) defined`;
    case 'createIndex':
      return `index ${change.index.name} on ${table} is defined but not in the database`;
    case 'dropIndex':
      return `index ${change.index.name} on ${table} is in the database but not defined`;
    case 'addForeignKey':
      return `${table}.${change.foreignKey.columns.join(', ')} should reference ${change.foreignKey.table}`;
    case 'dropForeignKey':
      return `foreign key ${change.foreignKey.name} on ${table} is in the database but not defined`;
    case 'addCheck':
      return `check ${change.check.name} on ${table} is defined but not in the database`;
    case 'dropCheck':
      return `check ${change.check.name} on ${table} is in the database but not defined`;
  }
}

function describeColumn(column: ColumnSchema): string {
  const parts = [column.type, column.nullable ? 'null' : 'not null'];
  if (column.identity) {
    parts.push('generated');
  }
  if (column.default !== undefined) {
    parts.push(`default ${column.default}`);
  }
  if (column.generated !== undefined) {
    parts.push(`computed as ${column.generated.expression}`);
  }
  return parts.join(' ');
}
