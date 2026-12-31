import type { DecimalSize } from './decimal.js';
import type { VectorDistance, VectorSize } from './vector.js';

export type ColumnKind =
  | 'id'
  | 'integer'
  | 'bigint'
  | 'real'
  | 'text'
  | 'uuid'
  | 'boolean'
  | 'timestamp'
  | 'date'
  | 'json'
  | 'bytes'
  | 'decimal'
  | 'array'
  | 'vector';

/** What happens to rows that reference a deleted row. */
export type ReferentialAction =
  'cascade' | 'restrict' | 'set null' | 'no action';

type DefaultValue =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'now' }
  | { readonly kind: 'sql'; readonly expression: string };

/** How `mapped()` stores the values of a column. */
export interface ColumnMapping<T, Stored> {
  /** What to store for a value. */
  toDatabase: (value: T) => Stored;
  /** The value for what was stored. */
  fromDatabase: (stored: Stored) => T;
}

type ColumnRole = 'deletedAt' | 'version';

export interface ColumnConfig {
  readonly kind: ColumnKind;
  readonly name: string | undefined;
  readonly nullable: boolean;
  readonly primaryKey: boolean;
  readonly unique: boolean;
  readonly index: boolean;
  readonly default: DefaultValue | undefined;
  readonly defaultFn: (() => unknown) | undefined;
  readonly onUpdate: (() => unknown) | 'now' | undefined;
  readonly values: readonly string[] | undefined;
  readonly decimal: DecimalSize | undefined;
  readonly element: ColumnConfig | undefined;
  readonly role?: ColumnRole;
  readonly scopedTo?: () => unknown;
  readonly vector?: VectorSize;
  readonly mapping?: ColumnMapping<unknown, unknown>;
  readonly encryptedFor?: string;
  readonly checked?: boolean;
  readonly generated?: string;
  readonly long?: boolean;
  readonly zoneless?: boolean;
  readonly small?: boolean;
}

declare const GENERATED: unique symbol;

/** A column the database computes, which inserts and updates cannot set. */
export interface GeneratedColumn {
  readonly [GENERATED]: true;
}

export interface ColumnBinding {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

/**
 * A column of a `table()`. `T` is its value, `Null` whether it may be null,
 * `Optional` whether an insert may leave it out, and `Key` whether it is the
 * primary key.
 */
export class Column<
  T = unknown,
  Null extends boolean = boolean,
  Optional extends boolean = boolean,
  Key extends boolean = boolean,
> {
  declare readonly phantom: {
    readonly value: T;
    readonly nullable: Null;
    readonly optional: Optional;
    readonly primaryKey: Key;
  };

  constructor(
    readonly config: ColumnConfig,
    readonly binding?: ColumnBinding,
  ) {}

  /** Allows null, the value when an insert leaves it out. */
  nullable(): Column<T, true, true, Key> {
    return this.with({ nullable: true });
  }

  /** A default written into the table's definition. */
  default(value: T): Column<T, Null, true, Key> {
    if (this.config.kind === 'vector') {
      throw new TypeError('A vector column takes defaultFn(), not default().');
    }
    if (this.config.encryptedFor !== undefined) {
      throw new TypeError(
        'An encrypted column takes defaultFn(), not default(), which would write the value into the schema.',
      );
    }
    const stored = this.config.mapping?.toDatabase(value) ?? value;
    if (!isLiteral(stored)) {
      throw new TypeError(
        'default() takes a string, number, boolean or bigint, or JSON for a json or array column; use defaultFn() for anything else.',
      );
    }
    return this.with({ default: { kind: 'value', value: stored } });
  }

  /** Defaults to the time of the insert, set by the database. */
  defaultNow(): Column<T, Null, true, Key> {
    if (this.config.kind !== 'timestamp') {
      throw new TypeError('defaultNow() is for timestamp columns.');
    }
    return this.with({ default: { kind: 'now' } });
  }

  /**
   * A default the database computes, such as `gen_random_uuid()`. `expression`
   * is SQL, as the database reports it: to PostgreSQL, `now() + interval '1 day'`
   * is `(now() + '1 day'::interval)`, and `check` keeps finding a difference
   * when it is written another way.
   */
  defaultSql(expression: string): Column<T, Null, true, Key> {
    if (this.config.kind === 'id') {
      throw new TypeError('The database already assigns an id() column.');
    }
    if (this.config.encryptedFor !== undefined) {
      throw new TypeError(
        'An encrypted column takes defaultFn(), not defaultSql(): the database cannot encrypt.',
      );
    }
    return this.with({ default: { kind: 'sql', expression } });
  }

  /** A default computed for each insert that leaves the column out, such as `randomUUID`. */
  defaultFn(fn: () => T): Column<T, Null, true, Key> {
    return this.with({ defaultFn: fn });
  }

  /** A value set on every update that does not set the column itself. */
  onUpdate(fn: () => T): Column<T, Null, Optional, Key> {
    return this.with({ onUpdate: fn });
  }

  /** Set to the time, by the database, on every update that does not set the column itself. */
  onUpdateNow(): Column<T, Null, Optional, Key> {
    if (this.config.kind !== 'timestamp') {
      throw new TypeError('onUpdateNow() is for timestamp columns.');
    }
    return this.with({ onUpdate: 'now' });
  }

  /**
   * Keeps every query of the table to rows with the value that `current`
   * returns, such as the tenant that a request is for. Inserts get the value,
   * and writing another one throws. Relations and filters over them are kept
   * to it too, but queries written with `sql` are not. While `current`
   * returns undefined, there is no limit; have it throw instead when it
   * should know.
   *
   * ```ts
   * const projects = table('projects', {
   *   id: id(),
   *   tenantId: text().scopedTo(tenantScope),
   *   name: text(),
   * });
   * ```
   */
  scopedTo(current: () => T | undefined): Column<T, Null, true, Key> {
    return this.with({ scopedTo: current });
  }

  /**
   * Has the database compute and store the value from other columns of the
   * row. `expression` is SQL, with column names as the database has them.
   * Call it last, since it takes the column out of what `insert()` and
   * `update()` accept.
   *
   * ```ts
   * total: integer().generatedAs('price * quantity'),
   * ```
   */
  generatedAs(
    expression: string,
  ): Column<T, Null, true, Key> & GeneratedColumn {
    const { config } = this;
    const set =
      config.default ?? config.defaultFn ?? config.onUpdate ?? config.role;
    if (set !== undefined || config.kind === 'id') {
      throw new TypeError(
        'A generated column takes its value from the expression alone.',
      );
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- marks the type only.
    return this.with({ generated: expression }) as Column<T, Null, true, Key> &
      GeneratedColumn;
  }

  primaryKey(): Column<T, Null, Optional, true> {
    return this.with({ primaryKey: true });
  }

  /** Adds a unique index on this column. */
  unique(): Column<T, Null, Optional, Key> {
    return this.with({ unique: true });
  }

  /** Adds an index on this column. */
  index(): Column<T, Null, Optional, Key> {
    return this.with({ index: true });
  }

  /** The column's name in the database. Defaults to the key, in the table's casing. */
  named(name: string): Column<T, Null, Optional, Key> {
    return this.with({ name });
  }

  bind(binding: ColumnBinding): Column<T, Null, Optional, Key> {
    return this.config.encryptedFor === ''
      ? new Column(
          {
            ...this.config,
            encryptedFor: `${binding.table}.${binding.name}`,
          },
          binding,
        )
      : new Column(this.config, binding);
  }

  private with<U, N extends boolean, O extends boolean, P extends boolean>(
    change: Partial<ColumnConfig>,
  ): Column<U, N, O, P> {
    return new Column({ ...this.config, ...change }, this.binding);
  }
}

function isLiteral(value: unknown): boolean {
  return (
    value === null ||
    ['string', 'number', 'boolean', 'bigint', 'object'].includes(typeof value)
  );
}

function column<T, Optional extends boolean = false>(
  kind: ColumnKind,
  change: Partial<ColumnConfig> = {},
): Column<T, false, Optional, false> {
  return new Column({
    kind,
    name: undefined,
    nullable: false,
    primaryKey: false,
    unique: false,
    index: false,
    default: undefined,
    defaultFn: undefined,
    onUpdate: undefined,
    values: undefined,
    decimal: undefined,
    element: undefined,
    ...change,
  });
}

/** An integer primary key the database assigns. */
export function id(): Column<number, false, true, true> {
  return column<number, true>('id').primaryKey();
}

/** Options of `integer()`. */
export interface IntegerOptions {
  /**
   * How many bytes the column's type has, which matters on PostgreSQL alone.
   * With `2` it is `smallint`, for a table that another tool made. Defaults
   * to 4.
   */
  size?: 2 | 4;
}

/** A 32-bit integer. */
export function integer({ size = 4 }: IntegerOptions = {}): Column<
  number,
  false,
  false,
  false
> {
  return column('integer', { small: size === 2 });
}

/** A 64-bit integer, read as a `bigint`. */
export function bigint(): Column<bigint, false, false, false> {
  return column('bigint');
}

/** Options of `real()`. */
export interface RealOptions {
  /**
   * How many bytes the column's type has, which matters on PostgreSQL alone.
   * With `4` it is PostgreSQL's own `real`, which keeps about 7 digits, for a
   * table that another tool made. Defaults to 8.
   */
  size?: 4 | 8;
}

/** A double-precision number. */
export function real({ size = 8 }: RealOptions = {}): Column<
  number,
  false,
  false,
  false
> {
  return column('real', { small: size === 4 });
}

/**
 * An exact number of up to `precision` digits, `scale` of them after the
 * point, for money and the like. Read and written as text, such as `'12.50'`,
 * since a `number` would round it. SQLite holds at most 18 digits.
 */
export function decimal(
  precision: number,
  scale = 0,
): Column<string, false, false, false> {
  const whole = Number.isInteger(precision) && Number.isInteger(scale);
  if (!whole || scale < 0 || precision < 1 || scale > precision) {
    throw new RangeError(
      `decimal() takes a number of digits and how many follow the point, not ${precision} and ${scale}.`,
    );
  }
  return column('decimal', { decimal: { precision, scale } });
}

const ELEMENTS: ReadonlySet<ColumnKind> = new Set([
  'integer',
  'bigint',
  'real',
  'text',
  'uuid',
  'boolean',
]);

/**
 * A list of values of one kind: `array(text())`. Filter with `contains()` and
 * `overlaps()`, and on PostgreSQL index it with `.using('gin')`. SQLite
 * stores it as JSON.
 */
export function array<T extends string | number | bigint | boolean>(
  of: Column<T, false, false, false>,
): Column<T[], false, false, false> {
  if (of.config.mapping !== undefined) {
    throw new TypeError(
      'array() cannot hold mapped() values; map the array instead.',
    );
  }
  if (!ELEMENTS.has(of.config.kind)) {
    throw new TypeError(`array() cannot hold ${of.config.kind} values.`);
  }
  return column('array', { element: of.config });
}

export interface TextOptions {
  /**
   * Whether values may be longer than 4000 bytes, which matters on Oracle
   * alone: it keeps them as a `clob`, which it can search with `like()` and
   * compare with `eq()`, but neither sort nor index.
   */
  long?: boolean;
}

/** Text. */
export function text({ long = false }: TextOptions = {}): Column<
  string,
  false,
  false,
  false
> {
  return column('text', { long });
}

/**
 * Text limited, in its type, to the given values. With `check`, the database
 * refuses other values too, through a constraint that migrations keep in step
 * with the list.
 */
export function oneOf<const Values extends readonly [string, ...string[]]>(
  values: Values,
  { check = false }: { readonly check?: boolean } = {},
): Column<Values[number], false, false, false> {
  return column('text', { values, checked: check });
}

/** A UUID, read as text. */
export function uuid(): Column<string, false, false, false> {
  return column('uuid');
}

/** True or false. */
export function boolean(): Column<boolean, false, false, false> {
  return column('boolean');
}

export interface TimestampOptions {
  /**
   * Whether the column's type has a time zone, which matters on PostgreSQL
   * alone. With `false` it is `timestamp without time zone`, as other ORMs
   * make it, and its times are read and written as UTC.
   */
  timeZone?: boolean;
}

/** A point in time, read as a `Date`. */
export function timestamp({ timeZone = true }: TimestampOptions = {}): Column<
  Date,
  false,
  false,
  false
> {
  return column('timestamp', { zoneless: !timeZone });
}

/** A calendar date, read and written as `YYYY-MM-DD`. */
export function date(): Column<string, false, false, false> {
  return column('date');
}

/** Any JSON value, typed as `T`. */
export function json<T>(): Column<T, false, false, false> {
  return column('json');
}

/** Binary data, read as a `Uint8Array`. */
export function bytes(): Column<Uint8Array, false, false, false> {
  return column('bytes');
}

/**
 * A list of `dimensions` numbers, such as an embedding of a text or an image,
 * to find the nearest of with `Repository.nearest()`. The numbers are stored
 * in single precision. `index()` makes the search fast on PostgreSQL, which
 * needs the pgvector extension.
 *
 * ```ts
 * const notes = table('notes', { id: id(), embedding: vector(1536).index() });
 * ```
 */
export function vector(
  dimensions: number,
  { distance = 'cosine' }: { readonly distance?: VectorDistance } = {},
): Column<number[], false, false, false> {
  if (!Number.isSafeInteger(dimensions) || dimensions < 1) {
    throw new RangeError(
      `vector() takes how many numbers it holds, not ${dimensions}.`,
    );
  }
  return column('vector', { vector: { dimensions, distance } });
}

/**
 * A column whose values are another type in the application than in the
 * database. Queries take the application's type, and compare and sort by what
 * is stored. Null stays null.
 *
 * ```ts
 * const price = mapped(integer(), {
 *   toDatabase: (money: Money) => money.cents,
 *   fromDatabase: (cents) => new Money(cents),
 * });
 * ```
 */
export function mapped<T, Stored>(
  stored: Column<Stored, false, false, false>,
  { toDatabase, fromDatabase }: ColumnMapping<T, Stored>,
): Column<T, false, false, false> {
  return new Column({
    ...stored.config,
    mapping: {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the column's type makes callers pass a T.
      toDatabase: (value) => toDatabase(value as T),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a column of this kind stores a Stored.
      fromDatabase: (value) => fromDatabase(value as Stored),
    },
  });
}

/** Options of `encrypted()`. */
export interface EncryptedOptions {
  /**
   * What the value is encrypted for, which it takes to read it again.
   * Defaults to `<table>.<column>`: before renaming either, set this to the
   * old names.
   */
  purpose?: string;
}

/**
 * A value of any JSON type that only the application can read: it is stored
 * encrypted, with the keys of `provideEncryption()` from `@tessellation/core`.
 * The database can't compare or sort it, so queries can only ask whether it
 * is null.
 *
 * ```ts
 * const customers = table('customers', { id: id(), taxNumber: encrypted() });
 * ```
 */
export function encrypted<T = string>({
  purpose = '',
}: EncryptedOptions = {}): Column<T, false, false, false> {
  return column('text', { encryptedFor: purpose });
}

/** When the row was inserted. */
export function createdAt(
  options?: TimestampOptions,
): Column<Date, false, true, false> {
  return timestamp(options).defaultNow();
}

/** When the row was inserted or last updated through the ORM. */
export function updatedAt(
  options?: TimestampOptions,
): Column<Date, false, true, false> {
  return timestamp(options).defaultNow().onUpdateNow();
}

/**
 * When the row was deleted, or null. On a table with this column, `delete()`
 * sets it and keeps the row, which queries then leave out: see
 * `Repository.withDeleted()`, `restore()` and `purge()`.
 */
export function deletedAt({ timeZone = true }: TimestampOptions = {}): Column<
  Date,
  true,
  true,
  false
> {
  return column<Date>('timestamp', {
    role: 'deletedAt',
    zoneless: !timeZone,
  }).nullable();
}

/**
 * How many times the row was written, from 1. Every update through the ORM
 * adds one, whatever value it is given for this column, so that
 * `Repository.updateUnchanged()` can tell whether a row is as it was read.
 */
export function version(): Column<number, false, true, false> {
  return column<number>('integer', { role: 'version' }).default(1);
}
