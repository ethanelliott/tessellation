import { type AnyRelation, type AnyTable, metaOf, tableName } from './table.js';
import { anyOf } from './where.js';

const CHUNK = 500;

type Loaded = Record<string, unknown>;

interface RelationSource {
  readonly table: AnyTable;
  related: (table: AnyTable) => {
    find: (options: {
      where: Record<string, unknown>;
      orderBy: Record<string, 'asc'>;
    }) => Promise<Loaded[]>;
  };
}

export async function loadRelations(
  repository: RelationSource,
  rows: Loaded[],
  wanted: Readonly<Record<string, unknown>>,
): Promise<void> {
  const { relations } = metaOf(repository.table);
  for (const [name, flag] of Object.entries(wanted)) {
    if (flag !== true) {
      continue;
    }
    if (!Object.hasOwn(relations, name)) {
      throw new TypeError(
        `${tableName(repository.table)} has no relation ${name}; add it with relations().`,
      );
    }
    const relation = relations[name];
    const related = await fetch(repository, relation, rows);
    for (const row of rows) {
      const key = row[relation.from];
      const matches = key === null ? [] : (related.get(identity(key)) ?? []);
      row[name] = relation.kind === 'one' ? (matches[0] ?? null) : matches;
    }
  }
}

async function fetch(
  repository: RelationSource,
  relation: AnyRelation,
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
  const target = repository.related(relation.target);
  const primary = metaOf(relation.target).primaryKey.at(0);
  const grouped = new Map<unknown, Loaded[]>();
  for (let start = 0; start < keys.length; start += CHUNK) {
    const found: Loaded[] = await target.find({
      where: { [relation.to]: anyOf(keys.slice(start, start + CHUNK)) },
      orderBy: primary === undefined ? {} : { [primary]: 'asc' },
    });
    for (const row of found) {
      const key = identity(row[relation.to]);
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

function identity(key: unknown): unknown {
  return key instanceof Date ? key.getTime() : key;
}
