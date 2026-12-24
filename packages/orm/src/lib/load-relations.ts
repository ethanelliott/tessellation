import { type AnyRelation, type AnyTable, metaOf, tableName } from './table.js';
import { anyOf } from './where.js';

const CHUNK = 500;

type Loaded = Record<string, unknown>;

interface RelatedOptions {
  readonly select?: readonly string[];
  readonly where?: Readonly<Record<string, unknown>>;
  readonly orderBy?: Readonly<Record<string, unknown>>;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface RelationSource {
  readonly table: AnyTable;
  readonly concurrent: boolean;
  related: (table: AnyTable) => {
    load: (options: RelatedOptions) => Promise<Loaded[]>;
  };
}

interface Load {
  readonly name: string;
  readonly relation: AnyRelation;
  readonly options: RelatedOptions;
}

type Related = ReadonlyMap<unknown, Loaded[]>;

const OPTIONS = {
  one: new Set(['select', 'with']),
  many: new Set(['select', 'with', 'where', 'orderBy']),
};

export async function loadRelations(
  repository: RelationSource,
  rows: Loaded[],
  wanted: Readonly<Record<string, unknown>>,
): Promise<void> {
  const loads = Object.entries(wanted)
    .filter(([, value]) => value !== undefined && value !== false)
    .map(([name, value]) => {
      const relation = relationOf(repository.table, name);
      return {
        name,
        relation,
        options: optionsOf(value, `with.${name}`, relation),
      };
    });
  const attach = ({ name, relation }: Load, related: Related): void => {
    for (const row of rows) {
      const key = row[relation.from];
      const matches = key === null ? [] : (related.get(identity(key)) ?? []);
      row[name] = relation.kind === 'one' ? (matches[0] ?? null) : matches;
    }
  };
  if (repository.concurrent) {
    const related = await Promise.all(
      loads.map((load) => fetch(repository, load, rows)),
    );
    loads.forEach((load, index) => {
      attach(load, related[index]);
    });
    return;
  }
  for (const load of loads) {
    attach(load, await fetch(repository, load, rows));
  }
}

function relationOf(table: AnyTable, name: string): AnyRelation {
  const { relations } = metaOf(table);
  if (!Object.hasOwn(relations, name)) {
    throw new TypeError(
      `${tableName(table)} has no relation ${name}; add it with relations(). To load a relation of a related table, relate to the table relations() returned.`,
    );
  }
  return relations[name];
}

function optionsOf(
  value: unknown,
  path: string,
  { kind }: AnyRelation,
): RelatedOptions {
  if (value === true) {
    return {};
  }
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`${path} must be true or an object of options.`);
  }
  const unknown = Object.keys(value).find((key) => !OPTIONS[kind].has(key));
  if (unknown !== undefined) {
    throw new TypeError(
      `${path} cannot take ${unknown}; it takes ${[...OPTIONS[kind]].join(', ')}.`,
    );
  }
  return value;
}

async function fetch(
  repository: RelationSource,
  { relation, options }: Load,
  rows: readonly Loaded[],
): Promise<Related> {
  const keys = [
    ...new Map(
      rows
        .map((row) => row[relation.from])
        .filter((key) => key !== null && key !== undefined)
        .map((key) => [identity(key), key]),
    ).values(),
  ];
  const target = repository.related(relation.target);
  const { select } = options;
  const hidden = select !== undefined && !select.includes(relation.to);
  const grouped = new Map<unknown, Loaded[]>();
  for (let start = 0; start < keys.length; start += CHUNK) {
    const found = await target.load({
      ...options,
      ...(hidden ? { select: [...select, relation.to] } : {}),
      where: {
        and: [
          { [relation.to]: anyOf(keys.slice(start, start + CHUNK)) },
          options.where ?? {},
        ],
      },
      orderBy: { ...options.orderBy, ...primaryOrder(relation, options) },
    });
    for (const row of found) {
      const key = identity(row[relation.to]);
      if (hidden) {
        Reflect.deleteProperty(row, relation.to);
      }
      const group = grouped.get(key);
      if (group === undefined) {
        grouped.set(key, [row]);
      } else {
        group.push(row);
      }
    }
  }
  return grouped;
}

function primaryOrder(
  { target }: AnyRelation,
  { orderBy = {} }: RelatedOptions,
): Record<string, 'asc'> {
  const primary = metaOf(target).primaryKey.at(0);
  return primary === undefined || orderBy[primary] !== undefined
    ? {}
    : { [primary]: 'asc' };
}

function identity(key: unknown): unknown {
  return key instanceof Date ? key.getTime() : key;
}
