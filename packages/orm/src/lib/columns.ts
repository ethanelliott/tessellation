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
  | 'bytes';

/** What happens to rows that reference a deleted row. */
export type ReferentialAction =
  'cascade' | 'restrict' | 'set null' | 'no action';

export type DefaultValue =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'now' };

interface Reference {
  readonly target: () => Column;
  readonly onDelete: ReferentialAction;
}

export interface ColumnConfig {
  readonly kind: ColumnKind;
  readonly name: string | undefined;
  readonly nullable: boolean;
  readonly primaryKey: boolean;
  readonly unique: boolean;
  readonly index: boolean;
  readonly default: DefaultValue | undefined;
  readonly defaultFn: (() => unknown) | undefined;
  readonly onUpdate: (() => unknown) | undefined;
  readonly references: Reference | undefined;
  readonly values: readonly string[] | undefined;
}

export interface ColumnBinding {
  readonly table: string;
  readonly key: string;
  readonly name: string;
}

/**
 * A column of a `table()`. `T` is its value, `Null` whether it may be null,
 * and `Optional` whether an insert may leave it out.
 */
export class Column<
  T = unknown,
  Null extends boolean = boolean,
  Optional extends boolean = boolean,
> {
  declare readonly phantom: {
    readonly value: T;
    readonly nullable: Null;
    readonly optional: Optional;
  };

  constructor(
    readonly config: ColumnConfig,
    readonly binding?: ColumnBinding,
  ) {}

  /** Allows null, the value when an insert leaves it out. */
  nullable(): Column<T, true, true> {
    return this.with({ nullable: true });
  }

  /** A default written into the table's definition. */
  default(value: T): Column<T, Null, true> {
    if (!isLiteral(value)) {
      throw new TypeError(
        'default() takes a string, number, boolean or bigint, or JSON for a json column; use defaultFn() for anything else.',
      );
    }
    return this.with({ default: { kind: 'value', value } });
  }

  /** Defaults to the time of the insert, set by the database. */
  defaultNow(): Column<T, Null, true> {
    if (this.config.kind !== 'timestamp') {
      throw new TypeError('defaultNow() is for timestamp columns.');
    }
    return this.with({ default: { kind: 'now' } });
  }

  /** A default computed for each insert that leaves the column out, such as `randomUUID`. */
  defaultFn(fn: () => T): Column<T, Null, true> {
    return this.with({ defaultFn: fn });
  }

  /** A value set on every update that does not set the column itself. */
  onUpdate(fn: () => T): Column<T, Null, Optional> {
    return this.with({ onUpdate: fn });
  }

  primaryKey(): Column<T, Null, Optional> {
    return this.with({ primaryKey: true });
  }

  /** Adds a unique index on this column. */
  unique(): Column<T, Null, Optional> {
    return this.with({ unique: true });
  }

  /** Adds an index on this column. */
  index(): Column<T, Null, Optional> {
    return this.with({ index: true });
  }

  /** A foreign key to another table's column; `onDelete` defaults to `no action`. */
  references(
    target: () => Column,
    options: { onDelete?: ReferentialAction } = {},
  ): Column<T, Null, Optional> {
    return this.with({
      references: { target, onDelete: options.onDelete ?? 'no action' },
    });
  }

  /** The column's name in the database. Defaults to the key, in the table's casing. */
  named(name: string): Column<T, Null, Optional> {
    return this.with({ name });
  }

  bind(binding: ColumnBinding): Column<T, Null, Optional> {
    return new Column(this.config, binding);
  }

  private with<U, N extends boolean, O extends boolean>(
    change: Partial<ColumnConfig>,
  ): Column<U, N, O> {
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
): Column<T, false, Optional> {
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
    references: undefined,
    values: undefined,
    ...change,
  });
}

/** An integer primary key the database assigns. */
export function id(): Column<number, false, true> {
  return column<number, true>('id', { primaryKey: true });
}

export function integer(): Column<number, false, false> {
  return column('integer');
}

/** A 64-bit integer, read as a `bigint`. */
export function bigint(): Column<bigint, false, false> {
  return column('bigint');
}

/** A double-precision number. */
export function real(): Column<number, false, false> {
  return column('real');
}

export function text(): Column<string, false, false> {
  return column('text');
}

/** Text limited, in its type, to the given values. */
export function oneOf<const Values extends readonly [string, ...string[]]>(
  values: Values,
): Column<Values[number], false, false> {
  return column('text', { values });
}

export function uuid(): Column<string, false, false> {
  return column('uuid');
}

export function boolean(): Column<boolean, false, false> {
  return column('boolean');
}

/** A point in time, read as a `Date`. */
export function timestamp(): Column<Date, false, false> {
  return column('timestamp');
}

/** A calendar date, read and written as `YYYY-MM-DD`. */
export function date(): Column<string, false, false> {
  return column('date');
}

/** Any JSON value, typed as `T`. */
export function json<T>(): Column<T, false, false> {
  return column('json');
}

export function bytes(): Column<Uint8Array, false, false> {
  return column('bytes');
}

/** When the row was inserted. */
export function createdAt(): Column<Date, false, true> {
  return timestamp().defaultNow();
}

/** When the row was inserted or last updated through the ORM. */
export function updatedAt(): Column<Date, false, true> {
  return timestamp()
    .defaultNow()
    .onUpdate(() => new Date());
}
