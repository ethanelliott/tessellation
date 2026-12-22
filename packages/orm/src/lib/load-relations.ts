import { type AnyRelation, type AnyTable, metaOf, tableName } from './table.js';
import { anyOf, LinkedTo } from './where.js';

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
  related: (table: AnyTable) => {
    load: (options: RelatedOptions) => Promise<Loaded[]>;
  };
}

const OPTIONS = {
  one: new Set(['select', 'with']),
  many: new Set(['select', 'with', 'where', 'orderBy']),
};

export async function loadRelations(
  repository: RelationSource,
  rows: Loaded[],
  wanted: Readonly<Record<string, unknown>>,
): Promise<void> {
  const { relations } = metaOf(repository.table);
  for (const [name, value] of Object.entries(wanted)) {
    if (value === undefined || value === false) {
      continue;
    }
    if (!Object.hasOwn(relations, name)) {
      throw new TypeError(
        `${tableName(repository.table)} has no relation ${name}; add it with relations(). To load a relation of a related table, relate to the table relations() returned.`,
      );
    }
    const relation = relations[name];
    const options = optionsOf(value, `with.${name}`, relation);
    const related = await fetch(repository, { relation, options }, rows);
    for (const row of rows) {
      const key = row[relation.from];
      const matches = key === null ? [] : (related.get(identity(key)) ?? []);
      row[name] = relation.kind === 'one' ? (matches[0] ?? null) : matches;
    }
  }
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
  { relation, options }: { relation: AnyRelation; options: RelatedOptions },
  rows: readonly Loaded[],
): Promise<Map<unknown, Loaded[]>> {
  const keys = [
    ...new Map(
      rows
        .map((row) => row[relation.from])
        .filter((key) => key !== null && key !== undefined)
        .map((key) => [identity(key), key]),
    ).values(),
  ];
  const { select } = options;
  const hidden = select !== undefined && !select.includes(relation.to);
  const target = repository.related(relation.target);
  const grouped = new Map<unknown, Loaded[]>();
  for (let start = 0; start < keys.length; start += CHUNK) {
    const chunk = keys.slice(start, start + CHUNK);
    const { condition, ownersOf } = await linksOf(repository, relation, chunk);
    const found = await target.load({
      ...options,
      ...(hidden ? { select: [...select, relation.to] } : {}),
      where: {
        and: [{ [relation.to]: condition }, options.where ?? {}],
      },
      orderBy: { ...options.orderBy, ...primaryOrder(relation, options) },
    });
    for (const row of found) {
      const owners = ownersOf(identity(row[relation.to]));
      if (hidden) {
        Reflect.deleteProperty(row, relation.to);
      }
      for (const owner of owners) {
        const group = grouped.get(owner) ?? [];
        group.push(row);
        grouped.set(owner, group);
      }
    }
  }
  return grouped;
}

interface Links {
  readonly condition: unknown;
  readonly ownersOf: (key: unknown) => Iterable<unknown>;
}

async function linksOf(
  repository: RelationSource,
  relation: AnyRelation,
  keys: readonly unknown[],
): Promise<Links> {
  if (relation.kind === 'one' || relation.link === undefined) {
    return { condition: anyOf(keys), ownersOf: (key) => [key] };
  }
  const { link } = relation;
  const rows = await repository.related(link.table).load({
    select: [link.from, link.to],
    where: { [link.from]: anyOf(keys) },
  });
  const owners = new Map<unknown, Set<unknown>>();
  for (const row of rows) {
    const key = identity(row[link.to]);
    const linked = owners.get(key) ?? new Set();
    linked.add(identity(row[link.from]));
    owners.set(key, linked);
  }
  return {
    condition: new LinkedTo(link, keys),
    ownersOf: (key) => owners.get(key) ?? [],
  };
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
