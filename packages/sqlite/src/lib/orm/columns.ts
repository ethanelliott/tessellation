import {
  type ColumnConfig,
  type ColumnContext,
  type ColumnKind,
  type ColumnSchema,
  decimalSize,
  decimalUnits,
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
  decimal: 'integer',
  array: 'text',
  vector: 'blob',
};

const MOST_DIGITS = 18;

export const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function quoteText(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

function typeOf(config: ColumnConfig): string {
  if (
    config.kind === 'decimal' &&
    decimalSize(config).precision > MOST_DIGITS
  ) {
    throw new RangeError(
      `SQLite holds decimals of at most ${MOST_DIGITS} digits, not ${decimalSize(config).precision}.`,
    );
  }
  return TYPES[config.kind];
}

export function listJson(values: readonly unknown[]): string {
  return JSON.stringify(values, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}

function literal(config: ColumnConfig, value: unknown): string | undefined {
  const { kind } = config;
  if (value === null) {
    return undefined;
  }
  if (kind === 'json') {
    return quoteText(JSON.stringify(value));
  }
  if (Array.isArray(value)) {
    return quoteText(listJson(value));
  }
  if (kind === 'decimal') {
    return String(decimalUnits(config, value));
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
  if (value.kind === 'sql') {
    return value.expression;
  }
  return value.kind === 'now' ? NOW : literal(config, value.value);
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
  const type = typeOf(config);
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
  const { generated } = definition;
  const parts = [quote(definition.name), definition.type];
  if (generated !== undefined) {
    const marker =
      generated.hash === undefined
        ? ''
        : `constraint "generated_${generated.hash}" `;
    parts.push(`${marker}generated always as (${generated.expression}) stored`);
  }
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
