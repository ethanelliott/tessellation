import { z } from 'zod';

import type { ColumnConfig } from '../columns.js';
import type { KeyOf } from '../find-options.js';
import {
  type AnyTable,
  columnOf,
  type Insert,
  type Row,
  tableName,
} from '../table.js';
import { columnSchemas } from './column-schemas.js';

type FromJson<V> = V extends Date | bigint ? string : V;

type InsertKeyOf<T extends AnyTable> = keyof Insert<T> & string;

/** What `rowSchema()` returns: the columns named, as rows have them. */
export type RowSchema<T extends AnyTable, K extends KeyOf<T>> = z.ZodObject<{
  [P in K]: z.ZodType<Row<T>[P], Row<T>[P]>;
}>;

type Given<T extends AnyTable, P extends InsertKeyOf<T>> = z.ZodType<
  Exclude<Insert<T>[P], undefined>,
  FromJson<Exclude<Insert<T>[P], undefined>>
>;

/** What `insertSchema()` returns: the columns named, without those that may be left out being required. */
export type InsertSchema<
  T extends AnyTable,
  K extends InsertKeyOf<T>,
> = z.ZodObject<{
  [P in K]: undefined extends Insert<T>[P]
    ? z.ZodOptional<Given<T, P>>
    : Given<T, P>;
}>;

/** What `updateSchema()` returns: the columns named, none of them required. */
export type UpdateSchema<
  T extends AnyTable,
  K extends InsertKeyOf<T>,
> = z.ZodObject<{ [P in K]: z.ZodOptional<Given<T, P>> }>;

/** What `paramsSchema()` returns: the columns named, read from text. */
export type ParamsSchema<T extends AnyTable, K extends KeyOf<T>> = z.ZodObject<{
  [P in K]: z.ZodType<NonNullable<Row<T>[P]>, string>;
}>;

/**
 * A zod object for rows of a table, for a route's `response`. Name the columns
 * to send: one that is added to the table later stays private until it is
 * listed here.
 *
 * ```ts
 * const Note = rowSchema(notes, ['id', 'text', 'pinned']).meta({ id: 'Note' });
 * const NoteWithAuthor = Note.extend({ author: rowSchema(users, ['name']) });
 * ```
 */
export function rowSchema<T extends AnyTable, const K extends KeyOf<T>>(
  table: T,
  columns: readonly K[],
): RowSchema<T, K> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each column named has a schema of its value's type.
  return shape(table, columns, (config) =>
    nullable(columnSchemas.output(config), config),
  ) as RowSchema<T, K>;
}

/**
 * A zod object for the values of an insert, for a route's `body`. Name the
 * columns that a client may set. Those with a default or that may be null are
 * optional. Text is any text: `extend()` it with stricter rules.
 *
 * ```ts
 * const NewNote = insertSchema(notes, ['text', 'pinned']).extend({
 *   text: z.string().trim().min(1),
 * });
 * ```
 */
export function insertSchema<
  T extends AnyTable,
  const K extends InsertKeyOf<T>,
>(table: T, columns: readonly K[]): InsertSchema<T, K> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each column named has a schema of its value's type.
  return shape(table, columns, (config, name) => {
    const schema = written(config, name);
    return mayBeLeftOut(config) ? schema.optional() : schema;
  }) as InsertSchema<T, K>;
}

/**
 * A zod object for the values of an update, for the `body` of a `PATCH`. Name
 * the columns that a client may change. All of them are optional.
 *
 * ```ts
 * const NoteChanges = updateSchema(notes, ['text', 'pinned']);
 * ```
 */
export function updateSchema<
  T extends AnyTable,
  const K extends InsertKeyOf<T>,
>(table: T, columns: readonly K[]): UpdateSchema<T, K> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each column named has a schema of its value's type.
  return shape(table, columns, (config, name) =>
    written(config, name).optional(),
  ) as UpdateSchema<T, K>;
}

/**
 * A zod object that reads columns from text, for the `params` or, made
 * `partial()`, the `query` of a route. A number too large for its column is
 * refused here, rather than by the database.
 *
 * ```ts
 * r.get('/:id', { params: paramsSchema(notes, ['id']), ... });
 * r.get('/', { query: paramsSchema(notes, ['pinned']).partial(), ... });
 * ```
 */
export function paramsSchema<T extends AnyTable, const K extends KeyOf<T>>(
  table: T,
  columns: readonly K[],
): ParamsSchema<T, K> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each column named has a schema of its value's type.
  return shape(table, columns, (config, name) =>
    known(columnSchemas.text(config), name, 'read from text'),
  ) as ParamsSchema<T, K>;
}

function shape(
  table: AnyTable,
  columns: readonly string[],
  schemaOf: (config: ColumnConfig, name: string) => z.ZodType,
): object {
  const schemas = columns.map((key) => [
    key,
    schemaOf(columnOf(table, key).config, `${tableName(table)}.${key}`),
  ]);
  return z.object(Object.fromEntries(schemas));
}

function written(config: ColumnConfig, name: string): z.ZodType {
  if (config.generated !== undefined) {
    throw new TypeError(`${name} is computed by the database.`);
  }
  return nullable(known(columnSchemas.input(config), name, 'checked'), config);
}

function known(
  schema: z.ZodType | undefined,
  name: string,
  use: string,
): z.ZodType {
  if (schema === undefined) {
    throw new TypeError(
      `The table does not say what ${name} holds, so it can't be ${use}. Leave it out here, and add it with extend().`,
    );
  }
  return schema;
}

function nullable(schema: z.ZodType, config: ColumnConfig): z.ZodType {
  return config.nullable ? schema.nullable() : schema;
}

function mayBeLeftOut(config: ColumnConfig): boolean {
  return (
    config.nullable ||
    config.kind === 'id' ||
    config.default !== undefined ||
    config.defaultFn !== undefined ||
    config.scopedTo !== undefined
  );
}
