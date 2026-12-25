import type { SchemaChange, TableChange, ViewChange } from '@tessellation/orm';
import type {
  RenderedMigration,
  SchemaDialect,
} from '@tessellation/orm/dialect';

import { quote, withQuotedNames } from '../names.js';
import { alterColumn, needsValue } from './column-changes.js';
import { column, columnDefinition } from './columns.js';
import {
  addForeignKey,
  addPrimaryKey,
  checkConstraint,
  createIndex,
  createTable,
  noteGenerated,
  type Output,
  primaryKeyName,
} from './table-statements.js';

type Change<K extends TableChange['kind']> = Extract<TableChange, { kind: K }>;

function setPrimaryKey(
  { table, current }: Change<'setPrimaryKey'>,
  output: Output,
): void {
  if (current.primaryKey.length > 0) {
    output.main.push(
      `alter table ${quote(table.name)} drop constraint ${primaryKeyName(table.name)} cascade`,
    );
  }
  if (table.primaryKey.length > 0) {
    output.main.push(addPrimaryKey(table));
  }
}

function addColumn(
  { column: added, table }: Change<'addColumn'>,
  output: Output,
): void {
  output.main.push(
    `alter table ${quote(table.name)} add (${columnDefinition(added)})`,
    ...noteGenerated(table.name, [added]),
  );
  if (needsValue(added)) {
    output.warnings.push(
      `${table.name}.${added.name} is not null with no default; adding it fails if ${table.name} has rows`,
    );
  }
}

function renderConstraint(
  change: Change<'addForeignKey' | 'dropForeignKey' | 'addCheck' | 'dropCheck'>,
  output: Output,
): void {
  const { name } = change.table;
  const dropped = (constraint: string): string =>
    `alter table ${quote(name)} drop constraint ${quote(constraint)}`;
  switch (change.kind) {
    case 'addForeignKey':
      output.foreignKeys.push(addForeignKey(name, change.foreignKey));
      return;
    case 'dropForeignKey':
      output.main.push(dropped(change.foreignKey.name));
      return;
    case 'addCheck':
      output.main.push(
        `alter table ${quote(name)} add ${checkConstraint(change.check)}`,
      );
      output.warnings.push(
        `check ${change.check.name} is added to ${name}; this fails if a row breaks it`,
      );
      return;
    case 'dropCheck':
      output.main.push(dropped(change.check.name));
  }
}

function renderTable(
  change: Change<'createTable' | 'dropTable'>,
  output: Output,
): void {
  const { table } = change;
  if (change.kind === 'dropTable') {
    output.dropped.push(`drop table ${quote(table.name)} cascade constraints`);
    output.warnings.push(`table ${table.name} is dropped with its data`);
    return;
  }
  output.main.push(
    createTable(table),
    ...noteGenerated(table.name, table.columns),
  );
  output.indexes.push(
    ...table.indexes.map((index) => createIndex(table.name, index)),
  );
  output.foreignKeys.push(
    ...table.foreignKeys.map((key) => addForeignKey(table.name, key)),
  );
}

function renderChange(change: TableChange, output: Output): void {
  const table = change.table.name;
  switch (change.kind) {
    case 'createTable':
    case 'dropTable':
      renderTable(change, output);
      return;
    case 'addColumn':
      addColumn(change, output);
      return;
    case 'dropColumn':
      output.main.push(
        `alter table ${quote(table)} drop column ${quote(change.column.name)} cascade constraints`,
      );
      output.warnings.push(
        `${table}.${change.column.name} is dropped with its data`,
      );
      return;
    case 'alterColumn':
      alterColumn(change, output);
      return;
    case 'setPrimaryKey':
      setPrimaryKey(change, output);
      return;
    case 'createIndex':
      output.indexes.push(createIndex(table, change.index));
      return;
    case 'dropIndex':
      output.droppedIndexes.push(`drop index ${quote(change.index.name)}`);
      return;
    default:
      renderConstraint(change, output);
  }
}

function renderView({ kind, view }: ViewChange, output: Output): void {
  const type = view.materialized ? 'materialized view' : 'view';
  const name = quote(view.name);
  if (kind === 'dropView') {
    output.main.push(`drop ${type} ${name}`);
    return;
  }
  output.views.push(
    `create ${type} ${name} as ${withQuotedNames(view.query)}`,
    `comment on ${view.materialized ? type : 'table'} ${name} is 'tessellation:view:${view.hash}'`,
    ...view.indexes.map((index) => createIndex(view.name, index)),
  );
}

function render(changes: readonly SchemaChange[]): RenderedMigration {
  const output: Output = {
    droppedIndexes: [],
    main: [],
    dropped: [],
    indexes: [],
    foreignKeys: [],
    warnings: [],
    views: [],
  };
  for (const change of changes) {
    if ('view' in change) {
      renderView(change, output);
    } else {
      renderChange(change, output);
    }
  }
  return {
    statements: [
      ...output.droppedIndexes,
      ...output.main,
      ...output.indexes,
      ...output.foreignKeys,
      ...output.dropped,
      ...output.views,
    ],
    transactional: true,
    warnings: output.warnings,
  };
}

export const oracleSchema: SchemaDialect = {
  name: 'oracle',
  importFrom: '@tessellation/oracle',
  begin: '',
  column,
  quote,
  referentialAction: (action) => (action === 'restrict' ? 'no action' : action),
  disturbsViews: () => false,
  render,
};
