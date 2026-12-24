import { UsageError } from '../usage-error.js';
import { camelCase, words } from './names.js';

interface FieldType {
  /** The function of `@tessellation/orm` that makes the column. */
  readonly column: string;
  readonly arguments: string;
  /** The schema of a value in a response. */
  readonly output: string;
  /** The schema of a value in a request body. */
  readonly input: string;
  /** A value for the generated test, as JSON. */
  readonly sample: string;
}

export interface Field extends FieldType {
  readonly name: string;
  readonly optional: boolean;
}

function simple(column: string, schema: string, sample: unknown): FieldType {
  return {
    column,
    arguments: '',
    output: schema,
    input: schema,
    sample: literal(sample),
  };
}

const TYPES: ReadonlyMap<string, FieldType> = new Map([
  ['text', simple('text', 'z.string()', 'Example')],
  ['integer', simple('integer', 'z.number().int()', 7)],
  ['number', simple('real', 'z.number()', 1.5)],
  [
    'decimal',
    {
      ...simple('decimal', 'z.string()', '12.50'),
      arguments: '12, 2',
      input: String.raw`z.string().regex(/^-?\d{1,10}(\.\d{1,2})?$/)`,
    },
  ],
  ['boolean', simple('boolean', 'z.boolean()', true)],
  ['date', simple('date', 'z.iso.date()', '2030-01-31')],
  [
    'timestamp',
    {
      ...simple('timestamp', 'z.date()', '2030-01-31T12:00:00.000Z'),
      input: 'z.coerce.date()',
    },
  ],
  ['uuid', simple('uuid', 'z.uuid()', '3f0a6a52-6c1e-4a52-9d0b-0f4a5e6b7c8d')],
]);

export function parseFields(given: readonly string[]): Field[] {
  const fields = given.map(parseField);
  const names = new Set(['id']);
  for (const { name } of fields) {
    if (names.has(name)) {
      throw new UsageError(
        name === 'id'
          ? 'Every table has an id already.'
          : `Two fields are named "${name}".`,
      );
    }
    names.add(name);
  }
  return fields;
}

function parseField(given: string): Field {
  const optional = given.endsWith('?');
  const text = optional ? given.slice(0, -1) : given;
  const colon = text.indexOf(':');
  const name = colon === -1 ? text : text.slice(0, colon);
  const type = colon === -1 ? 'text' : text.slice(colon + 1);
  return { ...typeOf(type, given), name: camelCase(words(name)), optional };
}

function typeOf(type: string, given: string): FieldType {
  if (type.includes(',')) {
    return oneOf(type.split(',').filter((value) => value !== ''));
  }
  const known = TYPES.get(type);
  if (known === undefined) {
    throw new UsageError(
      `"${given}" has an unknown type. Use ${[...TYPES.keys()].join(', ')}, or values separated by commas.`,
    );
  }
  return known;
}

function oneOf(values: readonly string[]): FieldType {
  const list = `[${values.map(literal).join(', ')}]`;
  return {
    ...simple('oneOf', `z.enum(${list})`, values.at(0)),
    arguments: list,
  };
}

function literal(value: unknown): string {
  return typeof value === 'string'
    ? `'${value.replaceAll('\\', '\\\\').replaceAll("'", String.raw`\'`)}'`
    : String(value);
}
