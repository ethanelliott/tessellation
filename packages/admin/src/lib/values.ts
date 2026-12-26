import {
  type ColumnConfig,
  type ColumnKind,
  decimalSize,
  decimalUnits,
} from '@tessellation/orm/dialect';

export class InvalidValue extends Error {
  override readonly name = 'InvalidValue';
}

const LONGEST_CELL = 80;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const LARGEST_INTEGER = 2 ** 31 - 1;

const TYPES: Partial<Record<ColumnKind, string>> = {
  integer: 'number',
  real: 'number',
  text: 'string',
  uuid: 'string',
  boolean: 'boolean',
};

export function isEditable({
  kind,
  mapping,
  encryptedFor,
  element,
}: ColumnConfig): boolean {
  return (
    mapping === undefined &&
    encryptedFor === undefined &&
    kind !== 'bytes' &&
    kind !== 'vector' &&
    element?.kind !== 'bigint'
  );
}

export function isHeavy({ kind }: ColumnConfig): boolean {
  return kind === 'bytes' || kind === 'vector';
}

export function textOf(config: ColumnConfig, value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (config.encryptedFor !== undefined) {
    return 'Encrypted';
  }
  if (value instanceof Uint8Array) {
    return `${value.byteLength} bytes`;
  }
  if (config.kind === 'vector' && Array.isArray(value)) {
    return `${value.length} numbers`;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, -1);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, plainBigints, 2);
  }
  return typeof value === 'string'
    ? value
    : JSON.stringify(value, plainBigints).replaceAll('"', '');
}

function plainBigints(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? String(value) : value;
}

export function cellOf(config: ColumnConfig, value: unknown): string {
  if (value === true || value === false) {
    return value ? 'Yes' : 'No';
  }
  const text = textOf(config, value);
  if (value instanceof Date) {
    return text.slice(0, 16).replace('T', ' ');
  }
  const line = text.replaceAll(/\s+/g, ' ');
  return line.length > LONGEST_CELL ? `${line.slice(0, LONGEST_CELL)}…` : line;
}

const PARSERS: Record<ColumnKind, (text: string) => unknown> = {
  id: wholeNumber,
  integer: wholeNumber,
  bigint: (text) => BigInt(matching(/^[+-]?\d+$/, text, 'a whole number')),
  real: (text) =>
    Number(
      matching(
        /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i,
        text,
        'a number',
      ),
    ),
  decimal: (text) => matching(/^-?\d+(?:\.\d+)?$/, text, 'a number'),
  text: (text) => text,
  uuid: (text) => matching(UUID, text, 'a UUID').toLowerCase(),
  boolean: (text) => matching(/^(?:true|false)$/, text, 'yes or no') === 'true',
  timestamp: (text) => time(text),
  date: (text) => matching(/^\d{4}-\d{2}-\d{2}$/, text, 'a date'),
  json: (text) => parsedJson(text),
  array: (text) => text,
  bytes: notEditable,
  vector: notEditable,
};

export function valueOf(config: ColumnConfig, text: string): unknown {
  const { kind, values, element } = config;
  const exact = kind === 'text' ? text : text.trim();
  if (values !== undefined && !values.includes(exact)) {
    throw new InvalidValue(`has to be one of ${values.join(', ')}`);
  }
  if (element !== undefined) {
    return listOf(exact, element.kind);
  }
  const value = PARSERS[kind](exact);
  if (kind === 'decimal') {
    checkSize(config, exact);
  }
  return value;
}

function checkSize(config: ColumnConfig, text: string): void {
  try {
    decimalUnits(config, text);
  } catch (error) {
    const { precision, scale } = decimalSize(config);
    throw new InvalidValue(
      `has to fit ${precision} digits, ${scale} of them after the point`,
      { cause: error },
    );
  }
}

export function isSafeToFind({ kind }: ColumnConfig, value: unknown): boolean {
  return (
    (kind !== 'integer' && kind !== 'id') ||
    (typeof value === 'number' && Math.abs(value) <= LARGEST_INTEGER)
  );
}

function matching(pattern: RegExp, text: string, what: string): string {
  if (!pattern.test(text)) {
    throw new InvalidValue(`has to be ${what}`);
  }
  return text;
}

function wholeNumber(text: string): number {
  const value = Number(matching(/^[+-]?\d+$/, text, 'a whole number'));
  if (!Number.isSafeInteger(value)) {
    throw new InvalidValue('is too large');
  }
  return value;
}

function time(text: string): Date {
  const value = new Date(`${text}Z`);
  if (Number.isNaN(value.getTime())) {
    throw new InvalidValue('has to be a date and time');
  }
  return value;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InvalidValue('has to be JSON', { cause: error });
  }
}

function listOf(text: string, kind: ColumnKind): unknown[] {
  const list = parsedJson(text);
  const type = TYPES[kind];
  if (!Array.isArray(list) || list.some((item) => typeof item !== type)) {
    throw new InvalidValue(`has to be a list, as JSON, of ${type}s`);
  }
  return list;
}

function notEditable(): never {
  throw new InvalidValue('cannot be changed here');
}
