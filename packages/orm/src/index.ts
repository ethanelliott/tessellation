export {
  type Aggregate,
  type AggregateOptions,
  type AggregateRow,
  type Aggregates,
  avg,
  count,
  countDistinct,
  max,
  min,
  sum,
} from './lib/aggregate.js';
export { type AuditEntry, auditStore, auditTable } from './lib/audit.js';
export { check, type CheckDefinition } from './lib/checks.js';
export {
  array,
  bigint,
  boolean,
  bytes,
  Column,
  type ColumnMapping,
  createdAt,
  date,
  decimal,
  deletedAt,
  encrypted,
  type EncryptedOptions,
  type GeneratedColumn,
  id,
  integer,
  type IntegerOptions,
  json,
  mapped,
  oneOf,
  real,
  type RealOptions,
  type ReferentialAction,
  text,
  type TextOptions,
  timestamp,
  type TimestampOptions,
  updatedAt,
  uuid,
  vector,
  version,
} from './lib/columns.js';
export type { Match } from './lib/comparison.js';
export {
  type ConstraintViolation,
  constraintViolation,
} from './lib/constraint-violation.js';
export { CursorError } from './lib/cursor.js';
export type {
  FindOneOptions,
  FindOptions,
  GetOptions,
  Loaded,
  ManyRelationOptions,
  MissingOption,
  NearestOptions,
  Neighbor,
  OneRelationOptions,
  OrderBy,
  Page,
  PageOptions,
  RankedOptions,
  Selected,
  WithOption,
} from './lib/find-options.js';
export { index, type IndexDefinition, unique } from './lib/indexes.js';
export { type JsonPattern, matching } from './lib/json-where.js';
export type {
  MigrationContext,
  MigrationModule,
  Migrations,
} from './lib/migrations/files.js';
export type { MigrateOptions } from './lib/migrations/migration-lock.js';
export type { MigrationStatus } from './lib/migrations/migrator.js';
export { type Absent, optional } from './lib/optional.js';
export {
  type ManyTo,
  type OneTo,
  type Related,
  type RelatedTables,
  type RelationBuilder,
  relations,
  type Resolved,
} from './lib/relations.js';
export { Repository } from './lib/repository.js';
export { RowNotFoundError } from './lib/row-not-found-error.js';
export type {
  SchemaChange,
  TableChange,
  ViewChange,
} from './lib/schema/diff.js';
export type { SearchOptions } from './lib/search.js';
export type { SqlQuery } from './lib/sql.js';
export { StaleRowError } from './lib/stale-row-error.js';
export type { StreamOptions } from './lib/stream.js';
export {
  type AnyTable,
  type Insert,
  type Link,
  type Many,
  type One,
  type Row,
  type Table,
  table,
  type Update,
} from './lib/table.js';
export {
  Factory,
  factory,
  type FactoryTarget,
  type TestTransaction,
} from './lib/testing.js';
export { endsWith, includes, startsWith } from './lib/text-conditions.js';
export type { VectorDistance } from './lib/vector.js';
export { type View, view, type ViewOptions } from './lib/view.js';
export {
  anyOf,
  between,
  contains,
  eq,
  gt,
  gte,
  ilike,
  like,
  lt,
  lte,
  type ManyWhere,
  ne,
  overlaps,
  type Where,
} from './lib/where.js';
export type {
  Increments,
  InsertOrIgnoreOptions,
  UpsertOptions,
  WriteOptions,
  Written,
} from './lib/write-options.js';
