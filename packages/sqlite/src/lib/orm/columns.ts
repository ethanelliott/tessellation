import type {
  ColumnConfig,
  ColumnContext,
  ColumnKind,
  ColumnSchema,
} from '@tessellation/orm/dialect';

const TYPES: Record<ColumnKind, string> = {
  id: 'integer',
  integer: 'integer',
  bigint: 'integer',
  real: 'real',
  text: 'text',
  uuid: 'text',
  boolean: 'integer',
  timestamp: 'text',
  date: 'text',
  json: 'text',
  bytes: 'blob',
};

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function quoteText(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

function literal(kind: ColumnKind, value: unknown): string | undefined {
  if (value === null) {
    return undefined;
  }
  if (kind === 'json') {
    return quoteText(JSON.stringify(value));
  }
  if (typeof value === 'boolean') {
    return value ? '1' : '0';
  }
  if (typeof value === 'string') {
    return quoteText(value);
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  throw new TypeError(`A ${kind} column cannot default to ${typeof value}.`);
}

function defaultOf(config: ColumnConfig): string | undefined {
  const value = config.default;
  if (value === undefined) {
    return undefined;
  }
  return value.kind === 'now' ? NOW : literal(config.kind, value.value);
}

export function isIdentity(
  type: string,
  name: string,
  primaryKey: readonly string[],
): boolean {
  return (
    type === 'integer' && primaryKey.length === 1 && primaryKey[0] === name
  );
}

export function column(
  config: ColumnConfig,
  context: ColumnContext,
): ColumnSchema {
  const type = TYPES[config.kind];
  const identity = isIdentity(type, context.name, context.primaryKey);
  return {
    name: context.name,
    type,
    nullable: config.nullable && !context.primaryKey.includes(context.name),
    default: identity ? undefined : defaultOf(config),
    identity,
  };
}

export function isLiteral(expression: string): boolean {
  return /^(?:'(?:[^']|'')*'|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/i.test(expression);
}

export function columnDefinition(definition: ColumnSchema): string {
  const parts = [quote(definition.name), definition.type];
  if (!definition.nullable) {
    parts.push('not null');
  }
  if (definition.identity) {
    parts.push('primary key autoincrement');
  }
  if (definition.default !== undefined) {
    parts.push(
      `default ${isLiteral(definition.default) ? definition.default : `(${definition.default})`}`,
    );
  }
  return parts.join(' ');
}
