import type { ColumnConfig } from './columns.js';
import type {
  ListOperator,
  QueryDialect,
  SearchTerms,
  SqlFragment,
} from './dialect.js';
import { asList, asWhere, hasColumn, isRelation } from './names-rows.js';
import {
  type AnyRelation,
  type AnyTable,
  checkComparable,
  columnName,
  columnOf,
  type ColumnsOf,
  type Link,
  type Many,
  metaOf,
  type One,
  type RelationsOf,
  type Row,
  scopeOf,
  tableName,
} from './table.js';

type Operator =
  | ListOperator
  | '='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'in'
  | 'like'
  | 'ilike'
  | 'between';

/** A comparison in a `where`, from `gt()`, `anyOf()` and the like. */
export class Condition<T> {
  declare readonly phantom: T;

  constructor(
    readonly operator: Operator,
    readonly operands: readonly unknown[],
  ) {}
}

export class LinkedTo {
  constructor(
    readonly link: Link,
    readonly owners: readonly unknown[],
  ) {}
}

/** Equal to `value`. A plain value in `where` means the same. */
export const eq = <T>(value: T): Condition<T> => new Condition('=', [value]);
/** Not equal to `value`; `ne(null)` means is not null. */
export const ne = <T>(value: T): Condition<NonNullable<T>> =>
  new Condition('<>', [value]);
export const gt = <T>(value: T): Condition<T> => new Condition('>', [value]);
export const gte = <T>(value: T): Condition<T> => new Condition('>=', [value]);
export const lt = <T>(value: T): Condition<T> => new Condition('<', [value]);
export const lte = <T>(value: T): Condition<T> => new Condition('<=', [value]);
/** Between `low` and `high`, inclusive. */
export const between = <T>(low: T, high: T): Condition<T> =>
  new Condition('between', [low, high]);
/** Equal to any of `values`; none matches an empty list. */
export const anyOf = <T>(values: readonly T[]): Condition<T> =>
  new Condition('in', values);
/** Matches a pattern, `%` for any text and `_` for any character. */
export const like = (pattern: string): Condition<string> =>
  new Condition('like', [pattern]);
/** An array column that holds every one of `values`. */
export const contains = <const T>(values: readonly T[]): Condition<T[]> =>
  new Condition('contains', [values]);
/** An array column that holds at least one of `values`. */
export const overlaps = <const T>(values: readonly T[]): Condition<T[]> =>
  new Condition('overlaps', [values]);
/** `like`, ignoring case. */
export const ilike = (pattern: string): Condition<string> =>
  new Condition('ilike', [pattern]);

/** What a value may be compared with: itself, a condition, or null where it can be null. */
export type Match<V> =
  V | Condition<NonNullable<V>> | (null extends V ? null : never);

/** Conditions on the rows a `many()` relation leads to. */
export interface ManyWhere<T extends AnyTable> {
  /** At least one related row matches; `{}` for at least one of any kind. */
  some?: Where<T>;
  /** No related row matches; `{}` for no related rows at all. */
  none?: Where<T>;
  /** Every related row matches, or there are none. */
  every?: Where<T>;
}

type RelatedMatch<R> =
  R extends One<infer Target, boolean>
    ? Where<Target>
    : R extends Many<infer Target>
      ? ManyWhere<Target>
      : never;

/**
 * Conditions on a table's columns, all of which must hold, combined with
 * `and`, `or` and `not`. A relation takes conditions on its related rows:
 * `{ author: { role: 'admin' }, steps: { some: { done: false } } }`. `sql`
 * adds a condition written with the database's `sql` tag, with column names
 * as the database has them: `{ sql: sql\`length(title) > ${10}\` }`. `matches`
 * takes what someone searched for, on a table with the `search` option.
 */
export type Where<T extends AnyTable> = {
  [K in keyof ColumnsOf<T>]?: Match<Row<T>[K]>;
} & {
  [K in Exclude<keyof RelationsOf<T>, keyof ColumnsOf<T>>]?: RelatedMatch<
    RelationsOf<T>[K]
  >;
} & {
  and?: readonly Where<T>[];
  or?: readonly Where<T>[];
  not?: Where<T>;
  sql?: SqlFragment;
} & {
  [K in Exclude<'matches', keyof ColumnsOf<T> | keyof RelationsOf<T>>]?: string;
};

export interface Scope<Q extends SqlFragment> {
  readonly table: AnyTable;
  readonly dialect: QueryDialect<Q>;
  readonly withDeleted: boolean;
}

interface Context<Q extends SqlFragment> extends Scope<Q> {
  readonly depth: number;
}

export function compileWhere<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>>,
  { table, dialect, withDeleted }: Scope<Q>,
): Q | undefined {
  return compile(where, { table, dialect, withDeleted, depth: 0 });
}

function compile<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>>,
  context: Context<Q>,
): Q | undefined {
  const { sql } = context.dialect;
  const parts = Object.entries(where)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => clause(key, value, context))
    .filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : sql.join(parts, sql` and `);
}

function clause<Q extends SqlFragment>(
  key: string,
  value: unknown,
  context: Context<Q>,
): Q | undefined {
  const { sql } = context.dialect;
  switch (key) {
    case 'and':
    case 'or':
      return combine(value, key, context);
    case 'sql':
      return sql`(${asFragment(value)})`;
    case 'not': {
      const inner = compile(asWhere(value), context);
      return inner === undefined ? sql`1 = 0` : sql`not (${inner})`;
    }
    default:
      if (isRelation(key, context.table)) {
        return related(key, value, context);
      }
      return key === 'matches' && !hasColumn(context.table, key)
        ? searchTerms(value, context).matches
        : compare(key, value, context);
  }
}

function combine<Q extends SqlFragment>(
  value: unknown,
  joiner: 'and' | 'or',
  context: Context<Q>,
): Q | undefined {
  const { sql } = context.dialect;
  const parts = asList(value, joiner).map(
    (item: unknown) =>
      compile(asWhere(item), context) ??
      sql.unsafe(joiner === 'and' ? '1 = 1' : '1 = 0'),
  );
  if (parts.length === 0) {
    return joiner === 'and' ? undefined : sql`1 = 0`;
  }
  return sql`(${sql.join(parts, sql.unsafe(` ${joiner} `))})`;
}

function compare<Q extends SqlFragment>(
  key: string,
  value: unknown,
  context: Context<Q>,
): Q {
  const column = columnOf(context.table, key);
  const name = nameOf(context, key);
  if (value instanceof LinkedTo) {
    return linkedTo(name, value, context);
  }
  if (!isNullCheck(value)) {
    checkComparable(context.table, key);
  }
  return comparison(name, value, {
    dialect: context.dialect,
    key,
    kind: column.config.kind,
    driver: (operand) => context.dialect.toDriver(column.config, operand),
  });
}

function isNullCheck(value: unknown): boolean {
  return value instanceof Condition
    ? value.operator !== 'in' && value.operands.every((item) => item === null)
    : value === null;
}

function nameOf<Q extends SqlFragment>(context: Context<Q>, key: string): Q {
  const name = identifierOf(context, key);
  return context.depth === 0 ? name : qualified(context, name);
}

function searchTerms<Q extends SqlFragment>(
  text: unknown,
  context: Context<Q>,
): SearchTerms<Q> {
  const { search } = metaOf(context.table);
  if (search === undefined) {
    throw new TypeError(
      `${tableName(context.table)} needs the search option to say which columns to search.`,
    );
  }
  if (typeof text !== 'string') {
    throw new TypeError('A search takes text.');
  }
  return context.dialect.search(
    search.columns.map((key) => nameOf(context, key)),
    { text, language: search.language },
  );
}

export function searchRank<Q extends SqlFragment>(
  text: string,
  scope: Scope<Q>,
): Q {
  return searchTerms(text, { ...scope, depth: 0 }).rank;
}

function linkedTo<Q extends SqlFragment>(
  name: Q,
  { link, owners }: LinkedTo,
  context: Context<Q>,
): Q {
  const { sql } = context.dialect;
  const links = { ...context, table: link.table, depth: 0 };
  return sql`${name} in (select ${identifierOf(links, link.to)} from ${sql.identifier(tableName(link.table))} where ${compare(link.from, anyOf(owners), links)}${kept(links, sql.identifier(tableName(link.table)))})`;
}

function identifierOf<Q extends SqlFragment>(
  { table, dialect }: Context<Q>,
  key: string,
): Q {
  return dialect.sql.identifier(columnName(columnOf(table, key)));
}

function related<Q extends SqlFragment>(
  key: string,
  value: unknown,
  context: Context<Q>,
): Q {
  const { sql } = context.dialect;
  const relation = metaOf(context.table).relations[key];
  const matching =
    (where: unknown) =>
    (target: Context<Q>): Q | undefined =>
      compile(asWhere(where), target);
  if (relation.kind === 'one') {
    return existing(relation, matching(value), context);
  }
  const parts = Object.entries(asWhere(value))
    .filter(([, where]) => where !== undefined)
    .map(([quantifier, where]) => {
      switch (quantifier) {
        case 'some':
          return existing(relation, matching(where), context);
        case 'none':
          return sql`not ${existing(relation, matching(where), context)}`;
        case 'every':
          return sql`not ${existing(relation, failing(matching(where)), context)}`;
        default:
          throw new TypeError(
            `where.${key} takes some, none or every, not ${quantifier}.`,
          );
      }
    });
  if (parts.length === 0) {
    throw new TypeError(`where.${key} needs some, none or every.`);
  }
  return sql.join(parts, sql` and `);
}

function failing<Q extends SqlFragment>(
  matching: (target: Context<Q>) => Q | undefined,
): (target: Context<Q>) => Q {
  return (target) => {
    const { sql } = target.dialect;
    const condition = matching(target);
    return condition === undefined
      ? sql`1 = 0`
      : sql`(${condition}) is not true`;
  };
}

function existing<Q extends SqlFragment>(
  relation: AnyRelation & { readonly link?: Link },
  condition: (target: Context<Q>) => Q | undefined,
  context: Context<Q>,
): Q {
  const { target, from, to, link } = relation;
  const { sql } = context.dialect;
  const inner = { ...context, table: target, depth: context.depth + 1 };
  const owner = qualified(context, identifierOf(context, from));
  const related = qualified(inner, identifierOf(inner, to));
  const rows = sql`${sql.identifier(tableName(target))} as ${sql.identifier(aliasOf(inner))}`;
  const matches = condition(inner);
  const matching =
    matches === undefined ? sql.unsafe('') : sql` and ${matches}`;
  const alias = sql.identifier(aliasOf(inner));
  const wanted =
    relation.kind === 'one'
      ? sql`${matching}${inScope(inner, alias)}`
      : sql`${matching}${kept(inner, alias)}`;
  if (link === undefined) {
    return sql`exists (select 1 from ${rows} where ${related} = ${owner}${wanted})`;
  }
  const linking = sql.identifier(`link_${inner.depth}`);
  const links = { ...context, table: link.table };
  return sql`exists (select 1 from ${sql.identifier(tableName(link.table))} as ${linking} inner join ${rows} on ${related} = ${linking}.${identifierOf(links, link.to)} where ${linking}.${identifierOf(links, link.from)} = ${owner}${wanted}${kept(links, linking)})`;
}

function kept<Q extends SqlFragment>(context: Context<Q>, rows: Q): Q {
  const { sql } = context.dialect;
  const { deletedAt } = metaOf(context.table);
  const scope = inScope(context, rows);
  return deletedAt === undefined || context.withDeleted
    ? scope
    : sql`${scope} and ${rows}.${identifierOf(context, deletedAt)} is null`;
}

export function inScope<Q extends SqlFragment>(
  context: Pick<Context<Q>, 'dialect' | 'table'>,
  rows: Q,
): Q {
  const { dialect, table } = context;
  const { sql } = dialect;
  let limits = sql.unsafe('');
  for (const [key, value] of Object.entries(scopeOf(table))) {
    if (value !== undefined) {
      const column = columnOf(table, key);
      const name = sql`${rows}.${sql.identifier(columnName(column))}`;
      limits = sql`${limits} and ${comparison(name, value, {
        dialect,
        key,
        driver: (operand) => dialect.toDriver(column.config, operand),
      })}`;
    }
  }
  return limits;
}

function qualified<Q extends SqlFragment>(context: Context<Q>, name: Q): Q {
  const { sql } = context.dialect;
  return sql`${sql.identifier(aliasOf(context))}.${name}`;
}

function aliasOf({
  depth,
  table,
}: Pick<Context<SqlFragment>, 'depth' | 'table'>): string {
  return depth === 0 ? tableName(table) : `related_${depth}`;
}

interface Compared<Q extends SqlFragment> {
  readonly dialect: QueryDialect<Q>;
  readonly key: string;
  readonly kind?: ColumnConfig['kind'];
  readonly driver: (operand: unknown) => unknown;
}

export function comparison<Q extends SqlFragment>(
  name: Q,
  value: unknown,
  { dialect, key, kind, driver }: Compared<Q>,
): Q {
  const { sql } = dialect;
  if (!(value instanceof Condition)) {
    return value === null
      ? sql`${name} is null`
      : sql`${name} = ${driver(value)}`;
  }
  const { operator, operands } = value;
  const [first, second] = operands;
  switch (operator) {
    case 'in':
      return operands.length === 0
        ? sql`1 = 0`
        : sql`${name} in (${sql.join(operands.map((item) => sql`${driver(item)}`))})`;
    case 'between':
      return sql`${name} between ${driver(first)} and ${driver(second)}`;
    case 'contains':
    case 'overlaps':
      if (kind !== 'array') {
        throw new TypeError(`${operator}() is for array columns, not ${key}.`);
      }
      return dialect.compareLists(operator, name, driver(first));
    case 'like':
      return sql`${name} like ${first}`;
    case 'ilike':
      return sql`lower(${name}) like lower(${first})`;
    case '<>':
      return first === null
        ? sql`${name} is not null`
        : sql`${name} <> ${driver(first)}`;
    default:
      return first === null && operator === '='
        ? sql`${name} is null`
        : sql`${name} ${sql.unsafe(operator)} ${driver(first)}`;
  }
}

function asFragment(value: unknown): SqlFragment {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('text' in value) ||
    !('values' in value)
  ) {
    throw new TypeError('where.sql takes a query written with the sql tag.');
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- checked to have a query's text and values above.
  return value as SqlFragment;
}
