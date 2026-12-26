import type { SqlQuery } from '@tessellation/orm';
import type { Executor, ExistingTables } from '@tessellation/orm/dialect';

import { quote, quoteText } from './columns.js';
import {
  columnsQuery,
  constraintsQuery,
  dependenciesQuery,
  indexesQuery,
  sequencesQuery,
  tablesQuery,
  typesQuery,
} from './existing-queries.js';

type Row = Readonly<Record<string, unknown>>;

const LARGEST: Readonly<Record<string, string>> = {
  smallint: '32767',
  integer: '2147483647',
  bigint: '9223372036854775807',
};

export async function existingTables(
  executor: Executor<SqlQuery>,
  wanted: readonly string[],
): Promise<ExistingTables> {
  const read = async (query: SqlQuery): Promise<readonly Row[]> =>
    (await executor.query(query)).rows;
  const all = await read(tablesQuery());
  const present = all.filter((row) => wanted.includes(text(row, 'name')));
  const names = present.map((row) => text(row, 'name'));
  const found: Found = {
    names,
    dependencies: await read(dependenciesQuery(names)),
    types: await read(typesQuery(names)),
    sequences: await read(sequencesQuery(names)),
    columns: await read(columnsQuery(names)),
    constraints: await read(constraintsQuery(names)),
    indexes: await read(indexesQuery(names)),
  };
  return {
    names,
    others: all
      .map((row) => text(row, 'name'))
      .filter((name) => !names.includes(name)),
    statements: statementsOf(found),
    warnings: [
      ...present.flatMap(tableWarnings),
      ...found.types.flatMap(typeWarnings),
      ...found.dependencies.flatMap(functionWarnings),
      ...found.constraints.flatMap(constraintWarnings),
    ],
  };
}

interface Found {
  readonly names: readonly string[];
  readonly dependencies: readonly Row[];
  readonly types: readonly Row[];
  readonly sequences: readonly Row[];
  readonly columns: readonly Row[];
  readonly constraints: readonly Row[];
  readonly indexes: readonly Row[];
}

function statementsOf(found: Found): string[] {
  const counters = found.sequences.filter((row) => row['identity'] !== true);
  return [
    ...found.dependencies.flatMap(extensionStatements),
    ...found.types.flatMap(typeStatements),
    ...counters.map(
      (row) =>
        `create sequence ${text(row, 'name')} as ${text(row, 'type')}${optionsOf(row)}`,
    ),
    ...found.names.map((name) => tableStatement(name, found)),
    ...counters.flatMap(ownerStatements),
    ...found.indexes.map((row) => text(row, 'definition')),
    ...found.constraints
      .filter((row) => row['type'] === 'f' && row['included'] === true)
      .map(
        (row) =>
          `alter table ${quote(text(row, 'table'))} add ${constraintLine(row)}`,
      ),
  ];
}

function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function list(row: Row, key: string): string[] {
  const value = row[key];
  return Array.isArray(value) ? value.map(String) : [];
}

function extensionStatements(row: Row): string[] {
  if (row['kind'] !== 'extension') {
    return [];
  }
  const create = `create extension if not exists ${quote(text(row, 'name'))}`;
  const schema = text(row, 'schema');
  return schema === ''
    ? [create]
    : [
        `create schema if not exists ${quote(schema)}`,
        `${create} with schema ${quote(schema)}`,
      ];
}

function typeStatements(row: Row): string[] {
  const name = text(row, 'name');
  if (row['type'] === 'e') {
    return [
      `create type ${name} as enum (${list(row, 'labels').map(quoteText).join(', ')})`,
    ];
  }
  if (row['type'] === 'd') {
    const expression = text(row, 'expression');
    return [
      [
        `create domain ${name} as ${text(row, 'base')}`,
        ...(expression === '' ? [] : [`default ${expression}`]),
        ...(row['required'] === true ? ['not null'] : []),
        ...list(row, 'checks'),
      ].join(' '),
    ];
  }
  return [];
}

function typeWarnings(row: Row): string[] {
  return row['type'] === 'e' || row['type'] === 'd'
    ? []
    : [
        `the type ${text(row, 'name')} is not an enum or a domain: create it in the migration yourself`,
      ];
}

function functionWarnings(row: Row): string[] {
  return row['kind'] === 'function'
    ? [
        `the function ${text(row, 'name')} is used by these tables: create it in the migration yourself`,
      ]
    : [];
}

function tableWarnings(row: Row): string[] {
  const name = text(row, 'name');
  const triggers = list(row, 'triggers');
  return [
    ...(row['partitioned'] === true
      ? [`${name} is partitioned, and is written as an ordinary table`]
      : []),
    ...(row['partition'] === true || row['inherits'] === true
      ? [`${name} belongs to another table, and is written as one of its own`]
      : []),
    ...(row['secured'] === true
      ? [`the row security of ${name} is left out`]
      : []),
    ...(triggers.length === 0
      ? []
      : [`these triggers of ${name} are left out: ${triggers.join(', ')}`]),
  ];
}

function constraintWarnings(row: Row): string[] {
  return row['included'] === false
    ? [
        `the foreign key ${text(row, 'name')} of ${text(row, 'table')} is left out, since ${text(row, 'target')} is`,
      ]
    : [];
}

function tableStatement(name: string, found: Found): string {
  const lines = [
    ...found.columns
      .filter((row) => row['table'] === name)
      .map((row) => columnLine(row, found.sequences)),
    ...found.constraints
      .filter((row) => row['table'] === name && row['type'] !== 'f')
      .map(constraintLine),
  ];
  return `create table ${quote(name)} (\n${lines.map((line) => `      ${line}`).join(',\n')}\n    )`;
}

function columnLine(row: Row, sequences: readonly Row[]): string {
  const collation = text(row, 'collation');
  return [
    quote(text(row, 'name')),
    text(row, 'type'),
    ...(collation === '' ? [] : [`collate ${collation}`]),
    ...valueOf(row, sequences),
    ...(row['required'] === true ? ['not null'] : []),
  ].join(' ');
}

function valueOf(row: Row, sequences: readonly Row[]): string[] {
  const identity = text(row, 'identity');
  const generated = text(row, 'generated');
  const expression = text(row, 'expression');
  if (identity !== '') {
    const sequence = sequences.find(
      (one) => one['table'] === row['table'] && one['column'] === row['name'],
    );
    const options = sequence === undefined ? '' : optionsOf(sequence).trim();
    return [
      `generated ${identity === 'a' ? 'always' : 'by default'} as identity`,
      ...(options === '' ? [] : [`(${options})`]),
    ];
  }
  if (expression === '') {
    return [];
  }
  return generated === ''
    ? [`default ${expression}`]
    : [
        `generated always as (${expression}) ${generated === 'v' ? 'virtual' : 'stored'}`,
      ];
}

function optionsOf(sequence: Row): string {
  const usual: Readonly<Record<string, string>> = {
    increment: '1',
    min: '1',
    max: LARGEST[text(sequence, 'type')],
    start: '1',
    cache: '1',
  };
  const words: Readonly<Record<string, string>> = {
    increment: 'increment by',
    min: 'minvalue',
    max: 'maxvalue',
    start: 'start with',
    cache: 'cache',
  };
  const given = Object.keys(usual)
    .filter((key) => text(sequence, key) !== usual[key])
    .map((key) => ` ${words[key]} ${text(sequence, key)}`);
  return [...given, ...(sequence['cycle'] === true ? [' cycle'] : [])].join('');
}

function ownerStatements(row: Row): string[] {
  const column = text(row, 'column');
  return column === ''
    ? []
    : [
        `alter sequence ${text(row, 'name')} owned by ${quote(text(row, 'table'))}.${quote(column)}`,
      ];
}

function constraintLine(row: Row): string {
  return `constraint ${quote(text(row, 'name'))} ${text(row, 'definition')}`;
}
